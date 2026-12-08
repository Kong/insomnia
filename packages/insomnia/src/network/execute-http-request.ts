import type { Environment, RequestTestResult, UserUploadEnvironment } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { v4 as uuidv4 } from 'uuid';

import {
  createSensitiveValueCollector,
  redactResponsePatch,
  redactTestResults,
  redactText,
  redactTimelineLine,
  withRedaction,
} from '~/common/network/sensitive-value-collector';
import { collectConfidentialRawValues } from '~/common/render';
import type { RenderContextAncestor } from '~/common/templating/types';
import { parseGraphQLReqeustBody } from '~/common/utils/graph-ql';
import type { ResponsePatch } from '~/main/network/libcurl-promise';
import type { TimingStep } from '~/main/network/request-timing';

import {
  defaultSendActionRuntime,
  type FetchRequestDataResult,
  responseTransform,
  type SendActionRuntime,
  sendCurlAndWriteTimeline,
  tryToExecuteAfterResponseScript,
  tryToExecutePreRequestScript,
  tryToInterpolateRequest,
  tryToTransformRequestWithPlugins,
} from './network';

/**
 * The subset of the collection runner's context the pipeline fills in: timing,
 * response identity and the redacted request URL. Kept structural so the
 * network layer does not import a route module.
 */
export interface RequestTestCollector {
  results: RequestTestResult[];
  duration: number;
  responseId: string;
  requestUrl: string;
  statusCode: number;
  statusMessage: string;
  size: number;
}

export interface ExecuteRequestOptions {
  transientVariables?: Environment;
  runtime?: SendActionRuntime;
  ignoreUndefinedEnvVariable?: boolean;
  userUploadEnvironment?: UserUploadEnvironment;
  iteration?: number;
  iterationCount?: number;
  testResultCollector?: RequestTestCollector;
  // The example Try-it flow has no Response document to hand an after-response
  // script, so it opts out; a normal send keeps this on.
  runAfterResponseScript?: boolean;
}

export type ExecutedResponsePatch = ResponsePatch & { requestTestResults?: RequestTestResult[] };

export type ExecuteHttpRequestOutcome =
  | {
      kind: 'error';
      stage: 'pre-request' | 'send' | 'after-response';
      error: string;
      nextRequestIdOrName?: string;
    }
  | { kind: 'skipped'; error: string; nextRequestIdOrName?: string }
  | {
      kind: 'response';
      // Final, redacted patch: the caller persists it (normal send) or renders it
      // in place (Try it). Never written to the database here.
      responsePatch: ExecutedResponsePatch;
      timeline: string[];
      nextRequestIdOrName?: string;
    };

export const executeHttpRequest = async (
  requestData: FetchRequestDataResult,
  options: ExecuteRequestOptions = {},
): Promise<ExecuteHttpRequestOutcome> => {
  const {
    userUploadEnvironment,
    ignoreUndefinedEnvVariable,
    testResultCollector,
    iteration,
    iterationCount,
    transientVariables: nullableTransientVariables,
    runtime = defaultSendActionRuntime,
    runAfterResponseScript = true,
  } = options;
  const { request } = requestData;
  const requestId = request._id;

  window.main.startExecution({ requestId });
  const collector = createSensitiveValueCollector(await services.organization.resolveHideSecretValues(request));
  if (collector) {
    // Pre-fill with every isConfidential:true KV pair's raw value across all five
    // environment layers, before the pre-request script (and its own early-exit paths:
    // a thrown error, or skipRequest) ever runs. Render below registers the same values
    // again (now rendered) — harmless, the collector dedupes via a Set.
    collectConfidentialRawValues(
      {
        ancestors: requestData.ancestors as RenderContextAncestor[],
        rootEnvironment: requestData.baseEnvironment,
        subEnvironment: requestData.environment,
        rootGlobalEnvironment: requestData.activeGlobalBaseEnvironment,
        subGlobalEnvironment: requestData.activeGlobalEnvironment,
      },
      collector,
    );
  }
  // Constructed up-front (before either script runs) rather than after render, so both
  // script executions and the curl send below can share one redacting runtime. redact()
  // reads the collector's live contents at call time, so values registered later by
  // render/vault-decrypt/tag-execution are still picked up on every subsequent write.
  const redactingRuntime = withRedaction(runtime, collector);
  const transientVariables = nullableTransientVariables || {
    ...models.environment.init(),
    _id: uuidv4(),
    type: models.environment.type,
    parentId: requestData.environment.parentId,
    modified: 0,
    created: Date.now(),
    name: 'Transient Environment',
    data: {},
  };

  window.main.addExecutionStep({ requestId, stepName: 'Executing pre-request script' });
  const mutatedContext = await tryToExecutePreRequestScript(
    requestData,
    transientVariables,
    userUploadEnvironment,
    iteration,
    iterationCount,
    redactingRuntime,
    collector,
  );

  if ('error' in mutatedContext) {
    window.main.completeExecutionStep({ requestId });
    return { kind: 'error', stage: 'pre-request', error: redactText(mutatedContext.error, collector) ?? '' };
  }

  if (mutatedContext.execution?.skipRequest) {
    window.main.completeExecutionStep({ requestId });
    return {
      kind: 'skipped',
      error: redactText('Request was cancelled by pre-request script', collector),
      nextRequestIdOrName: mutatedContext.execution?.nextRequestIdOrName,
    };
  }

  window.main.completeExecutionStep({ requestId });

  // Scripts can live on the request's ancestors too, so the decision is the
  // caller's, not this request's own field.
  const shouldRunAfterResponseScript = runAfterResponseScript;
  // Hide the after-response script during rendering, then restore it before the
  // after-response stage reads it.
  const afterResponseScript = mutatedContext.request.afterResponseScript
    ? `${mutatedContext.request.afterResponseScript}`
    : undefined;
  mutatedContext.request.afterResponseScript = '';

  window.main.addExecutionStep({ requestId, stepName: 'Rendering request' });
  const renderedResult = await tryToInterpolateRequest({
    request: mutatedContext.request,
    environment: mutatedContext.environment,
    purpose: 'send',
    extraInfo: undefined,
    baseEnvironment: mutatedContext.baseEnvironment,
    userUploadEnvironment: mutatedContext.userUploadEnvironment,
    transientVariables: mutatedContext.transientVariables,
    ignoreUndefinedEnvVariable,
    sensitiveValueCollector: collector,
  });
  const renderedRequest = await tryToTransformRequestWithPlugins(renderedResult);
  window.main.completeExecutionStep({ requestId });

  // TODO: remove this temporary hack to support GraphQL variables in the request body properly
  parseGraphQLReqeustBody(renderedRequest);

  window.main.addExecutionStep({ requestId, stepName: 'Sending request' });
  const response = await sendCurlAndWriteTimeline(
    renderedRequest,
    mutatedContext.clientCertificates,
    requestData.caCert,
    mutatedContext.settings,
    requestData.timelinePath,
    requestData.responseId,
    redactingRuntime,
  );
  window.main.completeExecutionStep({ requestId });

  if ('error' in response) {
    return {
      kind: 'error',
      stage: 'send',
      error: redactText(response.error, collector) ?? '',
      nextRequestIdOrName: mutatedContext.execution?.nextRequestIdOrName,
    };
  }

  const baseResponsePatch = await responseTransform(
    response,
    requestData.activeEnvironmentId,
    renderedRequest,
    renderedResult.context,
  );

  mutatedContext.request.afterResponseScript = afterResponseScript;
  let responsePatchSource = baseResponsePatch;
  let nextRequestIdOrName = mutatedContext.execution?.nextRequestIdOrName;
  if (shouldRunAfterResponseScript) {
    window.main.addExecutionStep({ requestId, stepName: 'Executing after-response script' });
    const postMutatedContext = await tryToExecuteAfterResponseScript({
      ...requestData,
      ...mutatedContext,
      transientVariables: mutatedContext.transientVariables || transientVariables,
      response,
      iteration,
      iterationCount,
      runtime: redactingRuntime,
      sensitiveValueCollector: collector,
    });

    if ('error' in postMutatedContext) {
      window.main.completeExecutionStep({ requestId });
      return {
        kind: 'error',
        stage: 'after-response',
        error: redactText(postMutatedContext.error, collector) ?? '',
        nextRequestIdOrName: postMutatedContext.execution?.nextRequestIdOrName,
      };
    }
    window.main.completeExecutionStep({ requestId });
    nextRequestIdOrName = postMutatedContext.execution?.nextRequestIdOrName;

    const preTestResults = mutatedContext.requestTestResults || [];
    const postTestResults = postMutatedContext.requestTestResults || [];
    if (testResultCollector) {
      // Mirrors the Response document below: these results are persisted again, in the
      // RunnerTestResult document the collection runner writes at the end of its run.
      testResultCollector.results = [
        ...testResultCollector.results,
        ...redactTestResults([...preTestResults, ...postTestResults], collector),
      ];
      const timingSteps = await window.main.getExecution({ requestId });
      testResultCollector.duration = timingSteps.reduce((acc: number, cur: TimingStep) => {
        return acc + (cur.duration || 0);
      }, 0);
      testResultCollector.responseId = response._id;
      // The fallback keeps the runner's own initial value, which is the request's *unrendered*
      // URL (`{{ _.base }}/login`) -- not a rendered secret, and request-result-card renders it
      // through RenderedText, which applies the preview policy.
      testResultCollector.requestUrl = redactText(renderedRequest.url, collector) || testResultCollector.requestUrl;
      testResultCollector.statusCode = baseResponsePatch.statusCode || 0;
      testResultCollector.statusMessage = baseResponsePatch.statusMessage || '';
      testResultCollector.size = baseResponsePatch.bytesRead || 0;
    }
    // Redacted once here so both write points in the caller persist the same patch.
    responsePatchSource = redactResponsePatch(
      {
        ...baseResponsePatch,
        // both pre-request and after-response test results are collected
        requestTestResults: [...preTestResults, ...postTestResults],
      },
      collector,
    );
  } else if (collector) {
    responsePatchSource = redactResponsePatch(baseResponsePatch, collector);
  }

  // Only the timeline file is redacted on write; the returned array is also rendered (Try it's
  // Console), so redact it here for every consumer.
  const timeline = 'timeline' in response ? response.timeline : [];

  return {
    kind: 'response',
    responsePatch: responsePatchSource,
    timeline: collector ? timeline.map(line => redactTimelineLine(line, collector)) : timeline,
    nextRequestIdOrName,
  };
};

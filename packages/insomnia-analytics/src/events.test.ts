import { describe, expect, it } from 'vitest';

import { AnalyticsEvent, InsoEvent } from './events';

describe('events', () => {
  it('AnalyticsEvent has expected entries', () => {
    expect(AnalyticsEvent.appStarted).toBe('App Started');
    expect(AnalyticsEvent.unitTestRun).toBe('Ran Individual Unit Test');
    expect(AnalyticsEvent.installPlugin).toBe('Plugin Installed');
    expect(AnalyticsEvent.skillCopyPromptClicked).toBe('Skill Copy Prompt Clicked');
    expect(AnalyticsEvent.environmentVariableMarkedConfidential).toBe('Environment Variable Marked Confidential');
    expect(AnalyticsEvent.exportOpenApiSpecClicked).toBe('Export OpenAPI Spec Clicked');
    expect(AnalyticsEvent.gitChangeStaged).toBe('Git Change Staged');
    expect(AnalyticsEvent.externalFileChangeDetected).toBe('External File Change Detected');
    expect(AnalyticsEvent.ntlmWarningShown).toBe('NTLM Warning Shown');
    expect(AnalyticsEvent.ntlmWarningDismissed).toBe('NTLM Warning Dismissed');
  });

  it('InsoEvent prefixes with inso_', () => {
    expect(InsoEvent.runTest).toBe('inso_run_test');
    expect(InsoEvent.script).toBe('inso_script');
  });
});

import type * as SpecRenderer from '@kong/spec-renderer/web-component';
import type { ParseResult } from '@kong/spec-renderer/web-component';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import YAML from 'yaml';

import { useIsLightTheme } from '~/ui/hooks/use-is-light-theme';

// Only the document part of spec-renderer is used: Insomnia's design sidebar already lists paths and
// schemas, so the package's own table of contents and its "Menu" drawer are not rendered.
const DOCUMENT_ELEMENT = 'kong-spec-renderer-document';

// Props of the SpecDocument component, set on the custom element as DOM properties. Properties (not
// attributes) keep booleans as booleans and let `document` be the parsed object rather than a string.
interface SpecDocumentProps {
  document: NonNullable<ParseResult['parsedDocument']>;
  tableOfContents: ParseResult['tableOfContents'] | null;
  currentPath: string;
  hideTryIt: boolean;
  hideInsomniaTryIt: boolean;
  hideDownloadButton: boolean;
  allowCustomServerUrl: boolean;
  controlAddressBar: boolean;
  allowContentScrolling: boolean;
  documentScrollingContainer: string;
}
type SpecDocumentElement = HTMLElement & Partial<SpecDocumentProps>;

const SPEC_UPDATE_DEBOUNCE_MS = 300;
// SpecDocument looks the scrolling container up with document.querySelector, so it needs a stable selector.
// Only one preview pane is mounted at a time.
const SCROLL_CONTAINER_ID = 'spec-renderer-preview-scroll-container';

const DOCUMENT_PROPS: Omit<SpecDocumentProps, 'document' | 'tableOfContents'> = {
  // Always '/': nothing in the preview changes the path, so the document stays one scrollable page.
  currentPath: '/',
  hideTryIt: false,
  // "Try it in Insomnia" opens insomnia.rest/run, which only makes sense outside the app.
  hideInsomniaTryIt: true,
  hideDownloadButton: true,
  allowCustomServerUrl: false,
  // When true, SpecDocument calls history.pushState, which would break the React Router location.
  controlAddressBar: false,
  allowContentScrolling: true,
  documentScrollingContainer: `#${SCROLL_CONTAINER_ID}`,
};

// Maps spec-renderer (Kongponents) design tokens onto the active Insomnia theme, so built-in and plugin
// themes both apply. Component tokens (buttons, inputs, dropdowns) fall back to these color tokens.
const mix = (color: string, percent: number) => `color-mix(in srgb, var(${color}) ${percent}%, transparent)`;
const THEME_VARS = {
  '--kui-font-family-text': 'var(--font-default)',
  '--kui-font-family-code': 'var(--font-monospace)',

  '--kui-color-background': 'var(--color-bg)',
  '--kui-color-background-inverse': 'var(--color-font)',
  '--kui-color-background-disabled': 'var(--hl-sm)',
  '--kui-color-background-neutral-weakest': 'var(--hl-xs)',
  '--kui-color-background-neutral-weaker': 'var(--hl-sm)',
  '--kui-color-background-neutral-weak': 'var(--hl-md)',
  '--kui-color-background-primary': 'var(--color-surprise)',
  '--kui-color-background-primary-strong': 'var(--color-surprise)',
  '--kui-color-background-primary-stronger': 'var(--color-surprise)',
  '--kui-color-background-primary-strongest': 'var(--color-surprise)',
  '--kui-color-background-primary-weaker': mix('--color-surprise', 30),
  '--kui-color-background-primary-weakest': mix('--color-surprise', 12),
  '--kui-color-background-danger': 'var(--color-danger)',
  '--kui-color-background-danger-weakest': mix('--color-danger', 15),
  '--kui-color-background-success-weak': 'var(--color-success)',
  '--kui-color-background-success-weakest': mix('--color-success', 15),
  '--kui-color-background-warning-weak': 'var(--color-warning)',
  '--kui-color-background-warning-weakest': mix('--color-warning', 15),

  '--kui-color-text': 'var(--color-font)',
  '--kui-color-text-inverse': 'var(--color-bg)',
  '--kui-color-text-disabled': 'var(--hl-xl)',
  '--kui-color-text-neutral': mix('--color-font', 65),
  '--kui-color-text-neutral-strong': mix('--color-font', 75),
  '--kui-color-text-neutral-stronger': mix('--color-font', 85),
  '--kui-color-text-neutral-strongest': mix('--color-font', 95),
  '--kui-color-text-primary': 'var(--color-surprise)',
  '--kui-color-text-primary-weak': 'var(--color-surprise)',
  '--kui-color-text-primary-strong': 'var(--color-surprise)',
  '--kui-color-text-primary-stronger': 'var(--color-surprise)',
  '--kui-color-text-primary-strongest': 'var(--color-surprise)',
  '--kui-color-text-danger': 'var(--color-danger)',
  '--kui-color-text-success': 'var(--color-success)',
  '--kui-color-text-warning': 'var(--color-warning)',

  '--kui-color-border': 'var(--hl-md)',
  '--kui-color-border-disabled': 'var(--hl-sm)',
  '--kui-color-border-neutral-weaker': 'var(--hl-sm)',
  '--kui-color-border-neutral-weak': 'var(--hl-md)',
  '--kui-color-border-primary': 'var(--color-surprise)',
  '--kui-color-border-primary-strong': 'var(--color-surprise)',
  '--kui-color-border-primary-stronger': 'var(--color-surprise)',
  '--kui-color-border-primary-strongest': 'var(--color-surprise)',
  '--kui-color-border-danger': 'var(--color-danger)',
} as CSSProperties;

// The web component renders into an open shadow root and injects its own styles there, so its dark code
// block rules (`[data-portal-color-mode=dark] .code-block .shiki`) can't see an attribute set on an ancestor
// outside the shadow root. Re-declare them against the host element instead.
const SHIKI_DARK_RULES = `
:host([data-portal-color-mode=dark]) .code-block .shiki,
:host([data-portal-color-mode=dark]) .code-block .shiki span,
:host([data-portal-color-mode=dark]) .default-markdown .shiki,
:host([data-portal-color-mode=dark]) .default-markdown .shiki span {
  --shiki-dark-bg: var(--kui-color-background-neutral-weakest);
  background-color: var(--shiki-dark-bg) !important;
  color: var(--shiki-dark) !important;
  font-style: var(--shiki-dark-font-style) !important;
  font-weight: var(--shiki-dark-font-weight) !important;
  text-decoration: var(--shiki-dark-text-decoration) !important;
}`;

let shikiDarkSheet: CSSStyleSheet | null = null;
const adoptShikiDarkRules = (shadowRoot: ShadowRoot) => {
  if (!shikiDarkSheet) {
    shikiDarkSheet = new CSSStyleSheet();
    shikiDarkSheet.replaceSync(SHIKI_DARK_RULES);
  }
  if (!shadowRoot.adoptedStyleSheets.includes(shikiDarkSheet)) {
    shadowRoot.adoptedStyleSheets = [...shadowRoot.adoptedStyleSheets, shikiDarkSheet];
  }
};

let loadRendererPromise: Promise<typeof SpecRenderer> | null = null;
// Loads the renderer (~3MB, Vue bundled in) only when the preview is first opened. Its styles ship inside
// the web component (injected into its shadow root), so dist/style.css is not needed.
const loadSpecRenderer = () => {
  loadRendererPromise ??= import('@kong/spec-renderer/web-component')
    .then(module => {
      // Registers all of the package's elements, including kong-spec-renderer-document.
      module.registerKongSpecRenderer();
      return module;
    })
    .catch(err => {
      loadRendererPromise = null;
      throw err;
    });
  return loadRendererPromise;
};

// Rejects text the renderer cannot show, with a message the user can act on. spec-renderer itself only
// logs these cases to the console and returns no document.
const getSpecError = (spec: string) => {
  let contents: unknown;
  try {
    contents = YAML.parse(spec);
  } catch (err) {
    return `The document is not valid YAML or JSON: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`;
  }
  if (!contents || typeof contents !== 'object' || !('openapi' in contents || 'swagger' in contents || 'asyncapi' in contents)) {
    return 'The document is not an OpenAPI, Swagger or AsyncAPI document.';
  }
  return null;
};

type PreviewState =
  | { status: 'loading' }
  | { status: 'empty' }
  | { status: 'ready'; result: ParseResult; error: string | null }
  | { status: 'error'; error: string };

export const SpecRendererPreview = ({ spec }: { spec: string }) => {
  const isLightTheme = useIsLightTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<PreviewState>({ status: 'loading' });
  const [debouncedSpec, setDebouncedSpec] = useState(spec);

  useEffect(() => {
    const timeout = setTimeout(() => setDebouncedSpec(spec), SPEC_UPDATE_DEBOUNCE_MS);
    return () => clearTimeout(timeout);
  }, [spec]);

  useEffect(() => {
    let isCancelled = false;
    const update = async (): Promise<(prev: PreviewState) => PreviewState> => {
      const { parseSpecDocument } = await loadSpecRenderer();
      if (!debouncedSpec.trim()) {
        return () => ({ status: 'empty' });
      }
      const specError = getSpecError(debouncedSpec);
      const result = specError ? null : await parseSpecDocument(debouncedSpec);
      if (result?.parsedDocument) {
        return () => ({ status: 'ready', result, error: null });
      }
      const error = specError ?? 'The document could not be rendered.';
      // While the user is typing, keep the last rendered document and show the error above it.
      return prev => (prev.status === 'ready' ? { ...prev, error } : { status: 'error', error });
    };
    update().then(
      next => !isCancelled && setState(next),
      err => !isCancelled && setState({ status: 'error', error: `Failed to load the documentation preview: ${err.message}` }),
    );
    return () => {
      isCancelled = true;
    };
  }, [debouncedSpec]);

  const result = state.status === 'ready' ? state.result : null;
  const colorMode = isLightTheme ? 'light' : 'dark';

  // The element is created and given its props before it is attached: Vue mounts a custom element as soon as
  // it is connected, and SpecDocument throws when it mounts without a document. React does not manage it.
  useEffect(() => {
    const container = containerRef.current;
    let element = container?.querySelector<SpecDocumentElement>(DOCUMENT_ELEMENT);
    if (!container || !result?.parsedDocument) {
      element?.remove();
      return;
    }
    const isNew = !element;
    element ??= document.createElement(DOCUMENT_ELEMENT) as SpecDocumentElement;
    // Vue re-renders a custom element synchronously on every property set, so setting `document` and then
    // `tableOfContents` renders once with the new document and the old table of contents. SpecDocument looks
    // the old entries up in the new document, which throws for AsyncAPI documents. Without a table of
    // contents it orders sections from the document alone, so clear it first to keep each render consistent.
    element.tableOfContents = null;
    Object.assign(element, DOCUMENT_PROPS, { document: result.parsedDocument });
    element.tableOfContents = result.tableOfContents ?? null;
    if (isNew) {
      container.append(element);
      if (element.shadowRoot) {
        adoptShikiDarkRules(element.shadowRoot);
      }
    }
  }, [result]);

  // Runs after the effect above, so a newly created element gets its color mode before the first paint.
  useEffect(() => {
    const element = containerRef.current?.querySelector<SpecDocumentElement>(DOCUMENT_ELEMENT);
    if (element) {
      element.dataset.portalColorMode = colorMode;
    }
  }, [colorMode, result]);

  const error = state.status === 'error' || state.status === 'ready' ? state.error : null;

  return (
    <div
      id={SCROLL_CONTAINER_ID}
      data-testid="spec-renderer-preview"
      className="h-full overflow-y-auto bg-(--color-bg) text-(--color-font)"
      style={THEME_VARS}
    >
      {error && (
        <p
          role="alert"
          className="sticky top-0 z-10 border-b border-solid border-(--hl-md) bg-(--color-bg) px-(--padding-md) py-(--padding-sm) text-(--color-danger)"
        >
          {error}
        </p>
      )}
      {state.status === 'empty' && (
        <p className="p-(--padding-md) text-(--hl)">Add an OpenAPI or AsyncAPI document to see its preview.</p>
      )}
      <div ref={containerRef} className="p-6" hidden={!result} />
    </div>
  );
};

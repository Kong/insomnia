import type { ExamplePatch, ExampleResponse, Request } from 'insomnia-data';
import { createContext, useContext } from 'react';

export interface ExampleEditorContextValue {
  // The open document, flattened to what its panes edit, and write-backs bound to
  // it.
  exampleId: string;
  description: string;
  // The snapshot in the shape the shared HTTP editors read.
  request: Request;
  // The canned response.
  response: ExampleResponse;
  patchExample: (patch: ExamplePatch) => void;
  patchExampleRequest: (patch: Partial<Request>) => void;
  patchExampleResponse: (patch: Partial<ExampleResponse>) => void;
}

/**
 * What the example editor's panes and their editors read and write, for the
 * editors that still read the open example implicitly. The shared headers and
 * parameters editors are controlled instead: they receive their document and
 * write-backs through props, so they work for any document the caller passes.
 */
export const ExampleEditorContext = createContext<ExampleEditorContextValue | null>(null);

export const useExampleEditorContext = () => useContext(ExampleEditorContext);

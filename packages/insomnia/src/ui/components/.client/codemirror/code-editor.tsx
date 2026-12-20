import './base-imports';

import classnames from 'classnames';
import clone from 'clone';
import CodeMirror, {
  type CodeMirrorLinkClickCallback,
  type EditorChange,
  type EditorConfiguration,
  type ShowHintOptions,
} from 'codemirror';
import type { GraphQLInfoOptions } from 'codemirror-graphql/info';
import type { ModifiedGraphQLJumpOptions } from 'codemirror-graphql/jump';
import deepEqual from 'deep-equal';
import type { KeyCombination } from 'insomnia-data/common';
import { isMac } from 'insomnia-data/common';
import { JSONPath } from 'jsonpath-plus';
import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Button, Menu, MenuItem, MenuTrigger, Popover, Toolbar } from 'react-aria-components';
import { useLatest, useMount, useUnmount } from 'react-use';
import vkBeautify from 'vkbeautify';

import { DEBOUNCE_MILLIS } from '~/common/constants';
import * as misc from '~/common/misc';
import { type NunjucksParsedTag, type nunjucksTagContextMenuOptions } from '~/common/templating/types';
import {
  containsExternalVaultTag,
  extractNunjucksTagFromCoords,
  replaceVaultTagIdIfNeeded,
} from '~/common/templating/utils';
import { AnalyticsEvent, trackOnceDaily } from '~/ui/analytics';
import { Icon } from '~/ui/components/icon';
import { createKeybindingsHandler, useDocBodyKeyboardShortcuts } from '~/ui/components/keydown-binder';
import { FilterHelpModal } from '~/ui/components/modals/filter-help-modal';
import { showModal } from '~/ui/components/modals/index';
import { NunjucksModal } from '~/ui/components/modals/nunjucks-modal';
import { UpgradeModal } from '~/ui/components/modals/upgrade-modal';
import { isKeyCombinationInRegistry } from '~/ui/components/settings/shortcuts';
import { useNunjucks, type UseNunjucksOptions } from '~/ui/context/nunjucks/use-nunjucks';
import { useEditorRefresh } from '~/ui/hooks/use-editor-refresh';
import { useOpenVariableSource } from '~/ui/hooks/use-open-variable-source';
import { usePlanData } from '~/ui/hooks/use-plan';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';
import { plugins } from '~/ui/plugins/renderer-bridge';
import { getTagDefinitions } from '~/ui/templating/renderer-safe';
import { ednPrettify } from '~/ui/utils/prettify/edn';
import { jsonPrettify } from '~/ui/utils/prettify/json';
import { queryXPath } from '~/ui/utils/xpath/query';

import { getCachedEditorState, setCachedEditorState } from './editor-state-cache';
import { hideVariableSourceTooltip, isVariableSourceTooltipInside } from './extensions/variable-source-tooltip';
import { normalizeIrregularWhitespace } from './normalize-irregular-whitespace';

// Stable options object so handleRender reference stays constant across re-renders.
// A new object per render would cause initEditor to re-run on every render.
const PREVIEW_NUNJUCKS_OPTIONS: UseNunjucksOptions = { renderContext: { purpose: 'preview' } };
const TAB_SIZE = 4;
const MAX_SIZE_FOR_LINTING = 1_000_000; // Around 1MB
const LONG_LINE_THRESHOLD = 10_000; // Collapse lines longer than 10,000 characters
const LONG_LINE_VISIBLE_CHARS = 20; // Show first/last 20 chars if meets LONG_LINE_THRESHOLD

export const shouldIndentWithTabs = ({ mode, indentWithTabs }: { mode?: string; indentWithTabs?: boolean }) => {
  // YAML is not valid when indented with Tabs
  const isYaml = mode?.includes('yaml') || false;
  // OpenAPI is not valid when indented with Tabs
  // TODO: OpenAPI in yaml is not valid with tabs, but in JSON is. Currently we do not differentiate and disable tabs regardless. INS-1390
  const isOpenAPI = mode === 'openapi';
  return indentWithTabs && !isYaml && !isOpenAPI;
};

const widget = (cm: CodeMirror.EditorFromTextArea | null, from: CodeMirror.Position, to: CodeMirror.Position) => {
  // Prevent retrieving an invalid content if undefined
  if (!from?.line || !to?.line) {
    return '\u2194';
  }
  const prevLine = cm?.getLine(from.line);
  if (!prevLine) {
    return '\u2194';
  }
  try {
    const squareBraceIsOutsideCurlyBrace = prevLine.lastIndexOf('[') > prevLine.lastIndexOf('{');
    const startToken = squareBraceIsOutsideCurlyBrace ? '[' : '{';
    const endToken = squareBraceIsOutsideCurlyBrace ? ']' : '}';
    const keys = Object.keys(JSON.parse(startToken + cm?.getRange(from, to) + endToken));
    return keys.length ? `\u21A4 ${keys.length} \u21A6` : '\u2194';
  } catch {
    return '\u2194';
  }
};

function setEditorValueWithTruncation(
  editor: CodeMirror.EditorFromTextArea | null,
  fullText: string,
  threshold = LONG_LINE_THRESHOLD,
) {
  if (!editor) {
    return;
  }
  if (fullText.length <= threshold) {
    // If the full text length is under the threshold, set it directly without processing
    editor.setValue(fullText);
    return;
  }
  // split the original text by line with different line breaks across Different OS
  const lines = fullText.split(/\r\n?|\n/);
  const longLinesMap: Record<number, string> = {};
  const markerMap = new Map<number, CodeMirror.TextMarker>();
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > threshold) {
      // save the original long line in a map for later restoration
      longLinesMap[i] = lines[i];
      // truncate the line, preserving both the start and end
      lines[i] = lines[i].slice(0, LONG_LINE_VISIBLE_CHARS) + lines[i].slice(-LONG_LINE_VISIBLE_CHARS);
    }
  }
  const makeToggleWidget = (lineNum: number, originalText: string): HTMLSpanElement => {
    const el = document.createElement('span');
    el.className = 'line-collapse-widget';
    el.style.cssText =
      'display:inline-block; padding:0 6px ;margin:0 2px; background:var(--hl-md); color:var(--color-font); border-radius:3px; font-size:0.85em; cursor:pointer; vertical-align:baseline;';
    el.textContent = '\u2026 Show full value \u2026';
    el.title = 'Expanding long values can affect performance';
    el.setAttribute('aria-label', 'Show full value');
    el.onclick = () => {
      // clear the marker and restore the original long line when the widget is clicked
      markerMap.get(lineNum)?.clear();
      editor.replaceRange(
        originalText,
        { line: lineNum, ch: 0 },
        { line: lineNum, ch: editor.getLine(lineNum).length },
      );
    };

    return el;
  };

  // Perform the editor update in a single operation to minimize reflows
  editor.operation(() => {
    const longLineMapKeys = Object.keys(longLinesMap);
    const hasLongLines = longLineMapKeys.length > 0;
    editor.setValue(hasLongLines ? lines.join('\n') : fullText);
    longLineMapKeys.forEach(lineStr => {
      const lineNum = Number.parseInt(lineStr, 10);
      const originalText = longLinesMap[lineNum];
      const editorMarker = editor.setBookmark(
        { line: lineNum, ch: LONG_LINE_VISIBLE_CHARS },
        { widget: makeToggleWidget(lineNum, originalText), insertLeft: true },
      );
      markerMap.set(lineNum, editorMarker);
    });
  });
}

export interface CodeEditorProps {
  autoPrettify?: boolean;
  className?: string;
  defaultValue?: string;
  dynamicHeight?: boolean;
  enableNunjucks?: boolean;
  filter?: string;
  filterHistory?: string[];
  getAutocompleteConstants?: () => string[] | PromiseLike<string[]>;
  getAutocompleteSnippets?: () => CodeMirror.Snippet[];
  hideGutters?: boolean;
  hideLineNumbers?: boolean;
  hintOptions?: ShowHintOptions;
  id: string;
  infoOptions?: GraphQLInfoOptions;
  jumpOptions?: ModifiedGraphQLJumpOptions;
  lintOptions?: Record<string, any>;
  showPrettifyButton?: boolean;
  mode?: string;
  noLint?: boolean;
  noMatchBrackets?: boolean;
  noStyleActiveLine?: boolean;
  // used only for saving env editor state, focusEvent doesn't work well
  onBlur?: (e: FocusEvent) => void;
  onFocus?: (e: Event, editor?: CodeMirror.Editor) => void;
  onChange?: (value: string, changeObj: EditorChange[]) => void;
  onCursorActivity?: (doc: CodeMirror.Editor) => void;
  onPaste?: (value: string) => string;
  onPrettify?: () => void;
  onClickLink?: CodeMirrorLinkClickCallback;
  pinToBottom?: boolean;
  placeholder?: string;
  readOnly?: boolean;
  truncateLongLines?: boolean;
  style?: object;
  // NOTE: for caching scroll and marks
  historyKey?: string;
  updateFilter?: (filter: string) => void;
}

const normalizeMimeType = (mode?: string) => {
  const mimeType = mode ? mode.split(';')[0] : 'text/plain';
  if (mimeType.includes('graphql-variables')) {
    return 'application/json';
  } else if (mimeType.includes('graphql')) {
    // Because graphQL plugin doesn't recognize application/graphql content-type
    return 'graphql';
  } else if (mimeType.includes('json')) {
    return 'application/json';
  } else if (mimeType.includes('clojure')) {
    return 'application/edn';
  } else if (mimeType.includes('xml')) {
    return 'application/xml';
  } else if (mimeType.includes('kotlin')) {
    return 'text/x-kotlin';
  } else if (mimeType.includes('yaml')) {
    // code-mirror doesn't recognize text/yaml or application/yaml
    // as a valid mime-type
    return 'yaml';
  }
  return mimeType;
};
export interface CodeEditorHandle {
  setValue: (value: string) => void;
  getValue: () => string;
  scrollToSelection: (chStart: number, chEnd: number, lineStart: number, lineEnd: number) => void;
  selectAll: () => void;
  focus: () => void;
  focusEnd: () => void;
  getCursor: () => CodeMirror.Position | undefined;
  setCursorLine: (lineNumber: number) => void;
  tryToSetOption: (key: keyof EditorConfiguration, value: any) => void;
  hasFocus: () => boolean;
  indexFromPos: (pos?: CodeMirror.Position) => number;
  getDoc: () => CodeMirror.Doc | undefined;
}
export const CodeEditor = memo(
  forwardRef<CodeEditorHandle, CodeEditorProps>(
    (
      {
        autoPrettify,
        className,
        defaultValue,
        dynamicHeight,
        enableNunjucks,
        filter,
        filterHistory,
        getAutocompleteConstants,
        getAutocompleteSnippets,
        hideGutters,
        hideLineNumbers,
        hintOptions,
        id,
        infoOptions,
        jumpOptions,
        lintOptions,
        showPrettifyButton,
        mode,
        noLint,
        noMatchBrackets,
        noStyleActiveLine,
        onFocus,
        onBlur,
        onChange,
        onCursorActivity,
        onPaste,
        onPrettify,
        onClickLink,
        pinToBottom,
        placeholder,
        readOnly,
        truncateLongLines,
        style,
        historyKey,
        updateFilter,
      },
      ref,
    ) => {
      const inputRef = useRef<HTMLInputElement>(null);
      const textAreaRef = useRef<HTMLTextAreaElement>(null);
      const codeMirror = useRef<CodeMirror.EditorFromTextArea | null>(null);
      const [originalCode, setOriginalCode] = useState('');
      const [jsonFilterMatchCount, setJsonFilterMatchCount] = useState<number | null>(null);
      const { settings } = useRootLoaderData()!;
      const { isOwner, isEnterprisePlan } = usePlanData();
      const indentSize = settings.editorIndentSize;
      const indentWithTabs = shouldIndentWithTabs({ mode, indentWithTabs: settings.editorIndentWithTabs });
      const indentChars = indentWithTabs ? '\t' : Array.from({ length: (indentSize || TAB_SIZE) + 1 }).join(' ');
      const extraKeys = useMemo(
        () => ({
          'Ctrl-Q': (cm: CodeMirror.Editor) => cm.foldCode(cm.getCursor()),
          [isMac ? 'Cmd-/' : 'Ctrl-/']: 'toggleComment',
          // Autocomplete
          'Ctrl-Space': 'autocomplete',
          // Change default find command from "find" to "findPersistent" so the
          // search box stays open after pressing Enter
          [isMac ? 'Cmd-F' : 'Ctrl-F']: 'findPersistent',
          [isMac ? 'Shift-Cmd--' : 'Shift-Ctrl--']: 'foldAll',
          [isMac ? 'Shift-Cmd-=' : 'Shift-Ctrl-=']: 'unfoldAll',
          'Shift-Tab': 'indentLess',
          // Indent with tabs or spaces
          // From https://github.com/codemirror/CodeMirror/issues/988#issuecomment-14921785
          'Tab': (cm: CodeMirror.Editor) =>
            cm.somethingSelected() ? cm.indentSelection('add') : cm.replaceSelection(indentChars, 'end'),
        }),
        [indentChars],
      );
      const { handleRender, handleGetRenderContext } = useNunjucks(PREVIEW_NUNJUCKS_OPTIONS);
      const openVariableSource = useOpenVariableSource();
      const isNunjucksEnabled = enableNunjucks && handleRender;
      const shouldTruncateLongLines = !!readOnly && !!truncateLongLines;

      const maybePrettifyAndSetValue = useCallback(
        (code?: string, forcePrettify?: boolean, filter?: string) => {
          const prettifyXML = (code: string, filter?: string) => {
            if (updateFilter && filter) {
              try {
                const results = queryXPath(code, filter);
                code = `<result>${results.map(r => r.outer).join('\n')}</result>`;
              } catch (err) {
                const errorMessage = err instanceof Error ? err.message : String(err);
                // Failed to parse filter (that's ok)
                code = `<error>${errorMessage}</error>`;
              }
            }
            try {
              return vkBeautify.xml(code, indentChars);
            } catch {
              // Failed to parse so just return original
              return code;
            }
          };
          const prettifyJSON = (code: string, filter?: string) => {
            try {
              let jsonString = code;
              if (updateFilter && filter) {
                try {
                  const codeObj = JSON.parse(code);
                  const results = JSONPath({ json: codeObj, path: filter.trim() }) as unknown[];
                  setJsonFilterMatchCount(results.length);
                  jsonString = JSON.stringify(results);
                } catch (err) {
                  console.log('[jsonpath] Error:', err);
                  setJsonFilterMatchCount(null);
                  jsonString = '[]';
                }
              }
              return jsonPrettify(jsonString, indentChars, autoPrettify);
            } catch {
              // That's Ok, just leave it
              return code;
            }
          };
          const prettifyEDN = (code: string) => {
            try {
              return ednPrettify(code);
            } catch {
              return code;
            }
          };
          if (typeof code !== 'string') {
            console.warn('Code editor was passed non-string value', code);
            return;
          }
          const shouldPrettify = forcePrettify || autoPrettify;
          if (shouldPrettify) {
            setOriginalCode(code);
            if (mode?.includes('xml')) {
              code = prettifyXML(code, filter);
            } else if (mode?.includes('json')) {
              code = prettifyJSON(code, filter);
            } else if (mode?.includes('edn')) {
              code = prettifyEDN(code);
            }
          }
          // this prevents codeMirror from needlessly setting the same thing repeatedly (which has the effect of moving the user's cursor and resetting the viewport scroll: a bad user experience)
          const currentCode = codeMirror.current?.getValue();
          if (currentCode === code) {
            return;
          }
          shouldTruncateLongLines
            ? setEditorValueWithTruncation(codeMirror.current, code)
            : codeMirror.current?.setValue(code || '');
        },
        [autoPrettify, shouldTruncateLongLines, updateFilter, indentChars, mode],
      );

      useDocBodyKeyboardShortcuts({
        beautifyRequestBody: () => {
          if (mode?.includes('json') || mode?.includes('xml')) {
            maybePrettifyAndSetValue(codeMirror.current?.getValue());
          }
        },
      });

      // NOTE: maybe we don't need this anymore? Maybe not.
      const persistState = useCallback(() => {
        if (historyKey && codeMirror.current) {
          const scrollInfo = codeMirror.current.getScrollInfo();
          // A hidden or unmounting editor reports a zero-size viewport, so only
          // persist a valid scroll position — but ALWAYS persist history (and
          // cursor/selections/marks), which are layout-independent. Bailing here
          // would drop the undo stack whenever the editor is toggled away while
          // hidden (markdown write<->preview, pre/after-response script tabs).
          const scroll = scrollInfo.height > 0 && scrollInfo.width > 0 ? scrollInfo : undefined;
          setCachedEditorState(historyKey, {
            scroll,
            // Only cache the value for editable editors, whose content can diverge
            // from `defaultValue` (unsaved edits). Read-only editors are always
            // authoritative from `defaultValue`. `valueSeed` records the model
            // baseline so restore can tell an unchanged model (reuse the cached
            // value + history) from an externally-updated one (use fresh defaultValue).
            value: readOnly ? undefined : codeMirror.current.getValue(),
            valueSeed: readOnly ? undefined : (defaultValue ?? ''),
            selections: codeMirror.current.listSelections(),
            cursor: codeMirror.current.getCursor(),
            history: codeMirror.current.getHistory(),
            marks: codeMirror.current
              .getAllMarks()
              .filter(mark => mark.__isFold)
              .map((mark): Partial<CodeMirror.MarkerRange> => {
                const markerRange = mark.find();
                return markerRange && 'from' in markerRange
                  ? markerRange
                  : {
                      from: undefined,
                      to: undefined,
                    };
              }),
          });
        }
      }, [historyKey, codeMirror, readOnly, defaultValue]);

      const initEditor = useCallback(() => {
        if (!textAreaRef.current) {
          return;
        }

        const showGuttersAndLineNumbers = !hideGutters && !hideLineNumbers;

        const transformEnums = (tagDef: NunjucksParsedTag): NunjucksParsedTag[] => {
          if (tagDef.args[0]?.type === 'enum') {
            return (
              tagDef.args[0].options?.map(option => {
                const optionName = misc.fnOrString(option.displayName, tagDef.args);
                const newDef = clone(tagDef);
                newDef.displayName = `${tagDef.displayName} ⇒ ${optionName}`;
                newDef.args[0].defaultValue = option.value;

                return newDef;
              }) || []
            );
          }
          return [tagDef];
        };

        const initialOptions: EditorConfiguration = {
          lineNumbers: showGuttersAndLineNumbers,
          placeholder: placeholder || '',
          foldGutter: showGuttersAndLineNumbers,
          autoRefresh: { delay: 2000 },
          lineWrapping: settings.editorLineWrapping ?? true,
          scrollbarStyle: 'native',
          lint: !noLint && !readOnly,
          matchBrackets: !noMatchBrackets,
          autoCloseBrackets: true,
          tabSize: indentSize || TAB_SIZE,
          indentUnit: indentSize || TAB_SIZE,
          hintOptions,
          info: infoOptions,
          viewportMargin: dynamicHeight ? Infinity : 30,
          readOnly: !!readOnly,
          selectionPointer: 'default',
          jump: jumpOptions,
          styleActiveLine: !noStyleActiveLine,
          indentWithTabs,
          showCursorWhenSelecting: false,
          cursorScrollMargin: 12,
          // Only set keyMap if we're not read-only. This is so things like ctrl-a work on read-only mode.
          keyMap: !readOnly && settings.editorKeyMap ? settings.editorKeyMap : 'default',
          extraKeys: CodeMirror.normalizeKeyMap(extraKeys),
          gutters: showGuttersAndLineNumbers
            ? ['CodeMirror-lint-markers', 'CodeMirror-linenumbers', 'CodeMirror-foldgutter']
            : [],
          foldOptions: {
            widget: (from: CodeMirror.Position, to: CodeMirror.Position) => widget(codeMirror.current, from, to),
          },
          mode: !isNunjucksEnabled ? normalizeMimeType(mode) : { name: 'nunjucks', baseMode: normalizeMimeType(mode) },
          environmentAutocomplete: {
            getVariables: async () => (!handleGetRenderContext ? [] : (await handleGetRenderContext())?.keys || []),
            getTags: async () => (!handleGetRenderContext ? [] : (await getTagDefinitions()).flatMap(transformEnums)),
            getConstants: getAutocompleteConstants,
            getSnippets: getAutocompleteSnippets,
            hotKeyRegistry: settings.hotKeyRegistry,
            autocompleteDelay: settings.autocompleteDelay,
          },
        };
        codeMirror.current = CodeMirror.fromTextArea(textAreaRef.current, initialOptions);
        codeMirror.current.on('beforeChange', (doc: CodeMirror.Editor, change: CodeMirror.EditorChangeCancellable) => {
          const isGraphqlWithChange = doc.getOption('mode') === 'graphql' && change.text.length > 0;
          if (isGraphqlWithChange) {
            // Don't allow non-breaking spaces because they break the GraphQL syntax
            change.update?.(change.from, change.to, change.text.map(normalizeIrregularWhitespace));
          }
          if (pinToBottom) {
            const scrollInfo = doc.getScrollInfo();
            const scrollPosition = scrollInfo.height - scrollInfo.clientHeight;
            doc.scrollTo(0, scrollPosition);
          }

          if (change.origin === 'paste' && change.update) {
            let translatedText = change.text.join('\n');
            if (onPaste) {
              translatedText = onPaste(translatedText);
            }
            if (containsExternalVaultTag(translatedText)) {
              translatedText = replaceVaultTagIdIfNeeded(translatedText);
            }
            if (translatedText !== change.text.join('\n')) {
              change.update(change.from, change.to, translatedText.split('\n'));
            }
          }
        });

        codeMirror.current.on('change', (doc: CodeMirror.Editor) => {
          if (pinToBottom) {
            const scrollInfo = doc.getScrollInfo();
            const scrollPosition = scrollInfo.height - scrollInfo.clientHeight;
            doc.scrollTo(0, scrollPosition);
          }
        });

        codeMirror.current.on('keydown', (doc: CodeMirror.Editor, event: KeyboardEvent) => {
          const pressedKeyComb: KeyCombination = {
            ctrl: event.ctrlKey,
            alt: event.altKey,
            shift: event.shiftKey,
            meta: event.metaKey,
            keyCode: event.keyCode,
          };

          const isUserDefinedKeyboardShortcut = isKeyCombinationInRegistry(pressedKeyComb, settings.hotKeyRegistry);
          const isAutoCompleteBinding = isKeyCombinationInRegistry(pressedKeyComb, {
            showAutocomplete: settings.hotKeyRegistry.showAutocomplete,
          });
          // Stop the editor from handling global keyboard shortcuts except for the autocomplete binding
          const isShortcutButNotAutocomplete = isUserDefinedKeyboardShortcut && !isAutoCompleteBinding;

          // Should not capture escape in order to exit modals
          const isEscapeKey = event.code === 'Escape';

          if (isShortcutButNotAutocomplete) {
            // @ts-expect-error -- unsound property assignment
            event.codemirrorIgnore = settings.editorKeyMap !== 'vim';
            // Stop the editor from handling the escape key
          } else if (isEscapeKey) {
            // @ts-expect-error -- unsound property assignment
            event.codemirrorIgnore = settings.editorKeyMap !== 'vim';
          } else {
            event.stopPropagation();

            // Enable graphql completion if we're in that mode
            if (doc.getOption('mode') === 'graphql') {
              // Only operate on one-letter keys. This will filter out
              // any special keys (Backspace, Enter, etc)
              const isModifier = event.metaKey || event.ctrlKey || event.altKey || event.key.length > 1;
              // You don't want to re-trigger the hint dropdown if it's already open
              // for other reasons, like forcing its display with Ctrl+Space
              const isDropdownActive = codeMirror.current?.isHintDropdownActive();
              if ((isAutoCompleteBinding || !isModifier) && !isDropdownActive) {
                doc.execCommand('autocomplete');
              }
            }
          }
        });

        codeMirror.current.on('scroll', persistState);
        codeMirror.current.on('fold', persistState);
        codeMirror.current.on('unfold', persistState);
        codeMirror.current.on('keyHandled', (_: CodeMirror.Editor, _keyName: string, event: Event) =>
          event.stopPropagation(),
        );
        codeMirror.current.setCursor({ line: -1, ch: -1 });

        // Actually set the value
        maybePrettifyAndSetValue(defaultValue || '', false, filter);
        // Clear history so we can't undo the initial set
        codeMirror.current?.clearHistory();
        // Setup Liquid template listeners
        if (!readOnly && isNunjucksEnabled && !settings.nunjucksPowerUserMode) {
          codeMirror.current?.enableNunjucksTags(
            handleRender,
            handleGetRenderContext,
            settings.showVariableSourceAndValue,
            id,
            openVariableSource,
          );
        }
        // Make URLs clickable
        if (onClickLink) {
          codeMirror.current.makeLinksClickable(onClickLink);
        }
        // Restore the state
        const cachedState = historyKey ? getCachedEditorState(historyKey) : undefined;
        if (cachedState) {
          const { scroll, selections, cursor, history, marks, value, valueSeed } = cachedState;
          // Reuse the cached content + undo stack only when the current model is
          // consistent with what was cached, i.e. `defaultValue` equals either:
          //   - the cached value  -> the model caught up to / saved that content
          //     (e.g. markdown's debounced onChange landed), or
          //   - the cached seed   -> the model is unchanged and the cached value is
          //     just unsaved edits on top of it.
          // If it matches neither, the model changed externally between two mounts
          // sharing a historyKey (a script/sync updated the environment/response),
          // so the fresh defaultValue wins and the stale value + history are dropped.
          // Restore the value first so it stays consistent with the restored undo
          // stack; the setHistory below replaces the throwaway history setValue creates.
          const currentDefault = defaultValue ?? '';
          const canReuse = value !== undefined && (currentDefault === value || currentDefault === valueSeed);
          if (canReuse && value !== codeMirror.current.getValue()) {
            codeMirror.current.setValue(value);
          }
          if (scroll) {
            codeMirror.current.scrollTo(scroll.left, scroll.top);
          }
          if (canReuse && history) {
            codeMirror.current.setHistory(history);
          }
          // NOTE: These won't be visible unless the editor is focused
          if (cursor) {
            codeMirror.current.setCursor(cursor.line, cursor.ch, { scroll: false });
          }
          if (selections) {
            codeMirror.current.setSelections(selections, undefined, { scroll: false });
          }
          // Restore marks one-by-one
          for (const { from, to } of marks || []) {
            // @ts-expect-error -- type unsoundness
            codeMirror.current.foldCode(from, to);
          }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [
        hideGutters,
        hideLineNumbers,
        placeholder,
        settings.editorLineWrapping,
        settings.editorKeyMap,
        settings.hotKeyRegistry,
        settings.autocompleteDelay,
        settings.nunjucksPowerUserMode,
        settings.showVariableSourceAndValue,
        noLint,
        readOnly,
        noMatchBrackets,
        indentSize,
        hintOptions,
        infoOptions,
        dynamicHeight,
        jumpOptions,
        noStyleActiveLine,
        indentWithTabs,
        extraKeys,
        handleRender,
        openVariableSource,
        mode,
        getAutocompleteConstants,
        getAutocompleteSnippets,
        persistState,
        maybePrettifyAndSetValue,
        defaultValue,
        filter,
        onClickLink,
        historyKey,
        handleGetRenderContext,
        pinToBottom,
        onPaste,
        id,
      ]);

      const cleanUpEditor = useCallback(() => {
        // Hide only a tooltip anchored inside this editor; another editor's tooltip survives.
        if (isVariableSourceTooltipInside(codeMirror.current?.getWrapperElement() ?? null)) {
          hideVariableSourceTooltip();
        }
        codeMirror.current?.toTextArea();
        codeMirror.current?.closeHintDropdown();
        codeMirror.current = null;
      }, []);

      useMount(() => {
        initEditor();
      });
      useEffect(() => {
        // If the wrapper's layout is still settling when initEditor's initial
        // setValue runs (e.g. inside react-resizable-panels not yet stable),
        // CodeMirror can leave the rendered line stuck. Force one once layout has painted.
        const raf = requestAnimationFrame(() => codeMirror.current?.refresh());
        return () => cancelAnimationFrame(raf);
      }, []);
      useUnmount(() => {
        persistState();
        cleanUpEditor();
      });

      const reinitialize = useCallback(() => {
        cleanUpEditor();
        initEditor();
      }, [cleanUpEditor, initEditor]);

      useEditorRefresh(reinitialize);

      const latestOnChangeRef = useLatest(onChange);

      useEffect(() => {
        const fn = misc.debounce((doc: CodeMirror.Editor, changeObj: EditorChange[]) => {
          if (latestOnChangeRef.current) {
            const value = doc.getValue()?.trim() || '';
            // Disable linting if the document reaches a maximum size or is empty
            const withinLintingThresholds = value.length > 0 && value.length < MAX_SIZE_FOR_LINTING;
            const isLintPropOn = !noLint;
            const shouldLint = withinLintingThresholds && isLintPropOn;
            const lintOption = lintOptions || true;
            try {
              const newValue = shouldLint ? lintOption : false;
              if (!deepEqual(codeMirror.current?.getOption('lint'), newValue)) {
                tryToSetOption('lint', newValue);
              }
            } catch (err) {
              const errorMessage = err instanceof Error ? err.message : String(err);
              console.log('[codemirror] Failed to set CodeMirror option', errorMessage);
            }
            latestOnChangeRef.current(doc.getValue() || '', changeObj);
            setOriginalCode(doc.getValue() || '');
          }
        }, DEBOUNCE_MILLIS);

        codeMirror.current?.on('changes', fn);
        return () => codeMirror.current?.off('changes', fn);
      }, [lintOptions, noLint, latestOnChangeRef]);

      useEffect(() => {
        const handleOnBlur = (_: CodeMirror.Editor, e: FocusEvent) => onBlur?.(e);
        codeMirror.current?.on('blur', handleOnBlur);
        return () => codeMirror.current?.off('blur', handleOnBlur);
      }, [onBlur]);

      useEffect(() => {
        const handleOnFocus = (_: CodeMirror.Editor, e: FocusEvent) => onFocus?.(e, _);
        codeMirror.current?.on('focus', handleOnFocus);
        return () => codeMirror.current?.off('focus', handleOnFocus);
      }, [onFocus]);

      const tryToSetOption = (key: keyof EditorConfiguration, value: any) => {
        try {
          codeMirror.current?.setOption(key, value);
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          console.log('[codemirror] Failed to set CodeMirror option', errorMessage, { key, value });
        }
      };
      useEffect(() => {
        const unsubscribe = window.main.on(
          'nunjucks-context-menu-command',
          (_, { key, tag, nunjucksTag, needsEnterprisePlan, displayName }) => {
            if (id === key) {
              if (needsEnterprisePlan && !isEnterprisePlan) {
                // show modal if current user is not an enterprise user and the command is an enterprise feature
                showModal(UpgradeModal, {
                  newPlan: 'enterprise',
                  featureName: displayName,
                  isOwner,
                });
                return;
              }
              if (nunjucksTag) {
                const { type, template, range } = nunjucksTag as nunjucksTagContextMenuOptions;
                if (type === 'edit') {
                  showModal(NunjucksModal, {
                    template: template,
                    onDone: (template: string | null) => {
                      const { from, to } = range;
                      codeMirror.current?.replaceRange(template!, from, to);
                    },
                  });
                } else if (type === 'delete') {
                  const { from, to } = range;
                  codeMirror.current?.replaceRange('', from, to);
                } else {
                  return;
                }
              } else {
                codeMirror.current?.replaceSelection(tag);
              }
            }
          },
        );
        return () => {
          unsubscribe();
        };
      }, [id, isEnterprisePlan, isOwner]);
      useEffect(() => tryToSetOption('hintOptions', hintOptions), [hintOptions]);
      useEffect(() => tryToSetOption('info', infoOptions), [infoOptions]);
      useEffect(() => tryToSetOption('jump', jumpOptions), [jumpOptions]);
      // This line will trigger codeMirror lint
      useEffect(() => tryToSetOption('lint', lintOptions), [lintOptions]);
      useEffect(
        () =>
          tryToSetOption(
            'mode',
            !isNunjucksEnabled ? normalizeMimeType(mode) : { name: 'nunjucks', baseMode: normalizeMimeType(mode) },
          ),
        [isNunjucksEnabled, mode],
      );

      useImperativeHandle(
        ref,
        () => ({
          setValue: value =>
            shouldTruncateLongLines
              ? setEditorValueWithTruncation(codeMirror.current, value)
              : codeMirror.current?.setValue(value || ''),
          getValue: () => codeMirror.current?.getValue() || '',
          selectAll: () =>
            codeMirror.current?.setSelection({ line: 0, ch: 0 }, { line: codeMirror.current.lineCount(), ch: 0 }),
          focus: () => codeMirror.current?.focus(),
          scrollToSelection: (chStart: number, chEnd: number, lineStart: number, lineEnd: number) => {
            codeMirror.current?.setSelection({ line: lineStart, ch: chStart }, { line: lineEnd, ch: chEnd });
            // If sizing permits, position selection just above center
            codeMirror.current?.scrollIntoView({ line: lineStart, ch: chStart }, window.innerHeight / 2 - 100);
          },
          focusEnd: () => {
            if (codeMirror.current && !codeMirror.current.hasFocus()) {
              codeMirror.current.focus();
            }
            codeMirror.current?.getDoc()?.setCursor(codeMirror.current.getDoc().lineCount(), 0);
          },
          getCursor: () => {
            return codeMirror.current?.getCursor();
          },
          setCursorLine: (lineNumber: number) => {
            codeMirror.current?.setCursor(lineNumber);
          },
          tryToSetOption,
          hasFocus: () => codeMirror.current?.hasFocus() as boolean,
          indexFromPos: (pos?: CodeMirror.Position) => (pos ? codeMirror.current?.indexFromPos(pos) || 0 : 0),
          getDoc: () => codeMirror.current?.getDoc(),
        }),
        [shouldTruncateLongLines],
      );

      useEffect(() => {
        const handleCursorActivity = (doc: CodeMirror.Editor) => {
          onCursorActivity?.(doc);
        };

        const handleFocus = (_: CodeMirror.Editor, event: Event) => {
          onFocus?.(event);
        };
        codeMirror.current?.on('cursorActivity', handleCursorActivity);

        codeMirror.current?.on('focus', handleFocus);

        return () => {
          codeMirror.current?.off('cursorActivity', handleCursorActivity);
          codeMirror.current?.off('focus', handleFocus);
        };
      }, [onCursorActivity, onFocus]);

      const showFilter = readOnly && (mode?.includes('json') || mode?.includes('xml'));
      const showPrettify = (showPrettifyButton && mode?.includes('json')) || mode?.includes('xml');

      return (
        <div
          className={classnames(className, {
            'editor': true,
            'editor--dynamic-height': dynamicHeight,
            'editor--readonly': readOnly,
          })}
          style={style}
          data-editor-type="text"
          data-testid="CodeEditor"
          onContextMenu={async event => {
            if (readOnly || !enableNunjucks) {
              return;
            }
            event.preventDefault();
            const pluginTemplateTags = await plugins.getTemplateTags();
            const target = event.target as HTMLElement;
            // right click on Liquid template tag
            if (target?.classList?.contains('nunjucks-tag')) {
              const { clientX, clientY } = event;
              const nunjucksTag = extractNunjucksTagFromCoords({ left: clientX, top: clientY }, codeMirror);
              if (nunjucksTag) {
                // show context menu for Liquid template tag
                window.main.showNunjucksContextMenu({ key: id, nunjucksTag, pluginTemplateTags });
              }
            } else {
              window.main.showNunjucksContextMenu({ key: id, pluginTemplateTags });
            }
          }}
        >
          <div
            className={classnames('editor__container', 'input', className)}
            style={{ fontSize: `${settings.editorFontSize}px` }}
          >
            <textarea
              id={id}
              ref={textAreaRef}
              style={{ display: 'none' }}
              readOnly={readOnly}
              autoComplete="off"
              defaultValue=""
            />
          </div>
          {showFilter || showPrettify ? (
            <div
              key={historyKey}
              className="flex h-(--line-height-sm) w-full items-center border-t border-solid border-(--hl-md) text-(--font-size-sm)"
            >
              {showFilter ? (
                <input
                  ref={inputRef}
                  key="filter"
                  type="text"
                  className="flex-1 pl-3"
                  title="Filter response body"
                  defaultValue={filter || ''}
                  placeholder={mode?.includes('json') ? '$.store.books[*].author' : '/store/books/author'}
                  onFocus={() => {
                    trackOnceDaily(AnalyticsEvent.responsePreviewJSONPathEntered);
                  }}
                  onKeyDown={createKeybindingsHandler({
                    Enter: () => {
                      const filter = inputRef.current?.value;
                      if (updateFilter) {
                        updateFilter(filter || '');
                      }
                      maybePrettifyAndSetValue(originalCode, false, filter);
                    },
                  })}
                  onChange={e => {
                    if (e.target.value === '') {
                      if (updateFilter) {
                        updateFilter('');
                      }
                      setJsonFilterMatchCount(null);
                      maybePrettifyAndSetValue(originalCode, false);
                    }
                  }}
                />
              ) : null}
              <Toolbar className="flex h-full items-center">
                {showFilter && filterHistory && filterHistory.length > 0 && (
                  <MenuTrigger>
                    <Button
                      aria-label="Filter History"
                      className="flex aspect-square h-full items-center justify-center rounded-xs text-sm text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
                    >
                      <Icon icon="clock" />
                    </Button>
                    <Popover className="flex min-w-max flex-col overflow-y-hidden">
                      <Menu
                        aria-label="Filter history menu"
                        selectionMode="single"
                        onAction={key => {
                          const index = Number(key);
                          const filter = filterHistory[index];
                          if (inputRef.current) {
                            inputRef.current.value = filter;
                          }
                          if (updateFilter) {
                            updateFilter(filter);
                          }
                          maybePrettifyAndSetValue(originalCode, false, filter);
                        }}
                        items={filterHistory.map((filter, index) => ({
                          id: filter,
                          name: filter,
                          key: index,
                        }))}
                        className="min-w-max overflow-y-auto rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) py-2 text-sm shadow-lg select-none focus:outline-hidden"
                      >
                        {item => (
                          <MenuItem
                            className="flex h-(--line-height-xs) w-full items-center gap-2 bg-transparent px-(--padding-md) whitespace-nowrap text-(--color-font) transition-colors hover:bg-(--hl-sm) focus:bg-(--hl-xs) focus:outline-hidden disabled:cursor-not-allowed aria-selected:font-bold"
                            aria-label={item.name}
                          >
                            <span>{item.name}</span>
                          </MenuItem>
                        )}
                      </Menu>
                    </Popover>
                  </MenuTrigger>
                )}

                {showFilter ? <FilterHelpModal isJSON={Boolean(mode?.includes('json'))} /> : null}
                {showPrettify ? (
                  <Button
                    key="prettify"
                    className="flex h-full items-center justify-center gap-2 px-4 py-1 text-xs text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
                    aria-label="Auto-format request body whitespace"
                    onPress={() => {
                      if (mode?.includes('json') || mode?.includes('xml')) {
                        maybePrettifyAndSetValue(codeMirror.current?.getValue(), true);
                      }
                      onPrettify?.();
                    }}
                  >
                    Beautify {mode?.includes('json') ? 'JSON' : mode?.includes('xml') ? 'XML' : ''}
                  </Button>
                ) : null}
              </Toolbar>
              {mode?.includes('json') && jsonFilterMatchCount !== null && (
                <span className="pr-3 italic">
                  {jsonFilterMatchCount} {jsonFilterMatchCount === 1 ? 'match' : 'matches'}
                </span>
              )}
            </div>
          ) : null}
        </div>
      );
    },
  ),
);
CodeEditor.displayName = 'CodeEditor';

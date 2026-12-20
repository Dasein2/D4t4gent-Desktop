import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLineGutter,
  highlightActiveLine,
  drawSelection,
} from "@codemirror/view";
import { EditorState, Compartment, Prec } from "@codemirror/state";
import { sql, MySQL, PostgreSQL } from "@codemirror/lang-sql";
import {
  autocompletion,
  closeBrackets,
  completionKeymap,
  closeBracketsKeymap,
  acceptCompletion,
  closeCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { bracketMatching, HighlightStyle, syntaxHighlighting, ensureSyntaxTree, indentOnInput } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { search, searchKeymap, highlightSelectionMatches } from "@codemirror/search";

const colors = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--db-keyword)", fontWeight: "600" },
  { tag: [tags.string, tags.regexp], color: "var(--db-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--db-constant)" },
  { tag: [tags.typeName, tags.standard(tags.name)], color: "var(--db-ink)" },
  { tag: tags.comment, color: "var(--muted)", fontStyle: "italic" },
]);
const words = {
  Find: "查找",
  Replace: "替换",
  next: "下一个",
  previous: "上一个",
  all: "全部",
  "match case": "区分大小写",
  "by word": "全字匹配",
  regexp: "正则",
  close: "关闭",
  replace: "替换",
  "replace all": "全部替换",
  "Go to line": "跳到行",
  go: "跳转",
};
function range(state, current) {
  const { from, to } = state.selection.main;
  if (from !== to) return { from, to };
  if (current) {
    const tree = ensureSyntaxTree(state, state.doc.length, 35);
    const statements = tree?.topNode.getChildren("Statement") ?? [];
    const target =
      statements.find((s) => s.from <= from && s.to >= from) ?? statements.find((s) => s.from >= from) ?? statements.at(-1);
    if (target) return { from: target.from, to: target.to };
  }
  return { from: 0, to: state.doc.length };
}

export function mountEditor(parent, tab, actions) {
  tab.commands = actions;
  const language = (tab.language ??= new Compartment());
  const dialect = tab.session.engine === "postgres" ? PostgreSQL : MySQL;
  const dialectFor = (schema) =>
    sql({ dialect, schema, defaultSchema: tab.schema || tab.session.default_scope, upperCaseKeywords: true });
  const state =
    tab.editorState ??
    EditorState.create({
      doc: tab.sql,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        bracketMatching(),
        closeBrackets(),
        indentOnInput(),
        syntaxHighlighting(colors),
        search({ top: true }),
        highlightSelectionMatches(),
        EditorState.phrases.of(words),
        EditorView.contentAttributes.of({ "aria-label": "SQL 编辑器", spellcheck: "false", autocapitalize: "off" }),
        language.of(dialectFor(actions.schema())),
        autocompletion({ maxRenderedOptions: 30, activateOnTypingDelay: 130 }),
        Prec.highest(
          keymap.of([
            {
              key: "Mod-Enter",
              run: () => {
                tab.commands.run();
                return true;
              },
            },
            {
              key: "Alt-Shift-f",
              mac: "Cmd-Shift-f",
              run: () => {
                tab.commands.format();
                return true;
              },
            },
            {
              key: "Mod-s",
              run: () => {
                tab.commands.save();
                return true;
              },
            },
            { mac: "Cmd-i", run: startCompletion },
            { key: "Tab", run: acceptCompletion },
          ]),
        ),
        keymap.of([
          ...completionKeymap,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          indentWithTab,
        ]),
      ],
    });
  const view = new EditorView({
    state,
    parent,
    dispatchTransactions(transactions, view) {
      view.update(transactions);
      if (transactions.some((tr) => tr.docChanged)) actions.change(view.state.doc.toString());
      if (transactions.some((tr) => tr.selection || tr.docChanged)) actions.position(view.state);
    },
  });
  view.scrollDOM.scrollTop = tab.editorTop || 0;
  view.scrollDOM.scrollLeft = tab.editorLeft || 0;
  if (tab.editorState) {
    tab.editorState = null;
    view.dispatch({ effects: language.reconfigure(dialectFor(actions.schema())) });
  }
  actions.position(view.state);
  return {
    focus: () => view.focus(),
    schema: () => view.dispatch({ effects: language.reconfigure(dialectFor(actions.schema())) }),
    read(current = false) {
      closeCompletion(view);
      const { from, to } = range(view.state, current);
      return { from, to, text: view.state.sliceDoc(from, to) };
    },
    replace({ from, to }, text) {
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        scrollIntoView: true,
      });
      view.focus();
    },
    insert(text) {
      view.dispatch({ ...view.state.replaceSelection(text), scrollIntoView: true });
      view.focus();
    },
    destroy() {
      tab.editorTop = view.scrollDOM.scrollTop;
      tab.editorLeft = view.scrollDOM.scrollLeft;
      tab.editorState = view.state;
      tab.commands = null;
      view.destroy();
    },
  };
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Maximize2,
  Minimize2,
  Copy,
  FileText,
  LoaderCircle,
  Pencil,
  Save,
  Search,
  X,
} from "lucide-react";
import { api, type FilePreview as PreviewResult } from "./types";
import HighlightedText from "./HighlightedText";
import { HIGHLIGHT_LIMIT, languageFor } from "./syntax";
const SIZE_KEY = "preview-size";
const MIN_W = 480,
  MIN_H = 320;
const LINE_HEIGHT = 22;
const clampSize = (w: number, h: number) => ({
  w: Math.max(MIN_W, Math.min(Math.round(w), window.innerWidth - 48)),
  h: Math.max(MIN_H, Math.min(Math.round(h), window.innerHeight - 48)),
});
const savedSize = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(SIZE_KEY) || "");
    if (typeof saved?.w === "number" && typeof saved?.h === "number")
      return clampSize(saved.w, saved.h);
  } catch {}
  return null;
};
export interface PreviewSource {
  sessionId: string | null;
  path: string;
  source: string;
}
export default function FilePreview({
  file,
  onClose,
}: {
  file: PreviewSource;
  onClose: () => void;
}) {
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [error, setError] = useState(""),
    [copyState, setCopyState] = useState(""),
    [editing, setEditing] = useState(false),
    [text, setText] = useState(""),
    [saving, setSaving] = useState(false),
    [status, setStatus] = useState(""),
    [overwriteAsk, setOverwriteAsk] = useState(false),
    [closeAsk, setCloseAsk] = useState(false);
  const [maximized, setMaximized] = useState(false),
    [size, setSize] = useState<{ w: number; h: number } | null>(savedSize);
  const [editHtml, setEditHtml] = useState<string | null>(null),
    [composing, setComposing] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const editorHl = useRef<HTMLPreElement>(null);
  const editorLineNumbers = useRef<HTMLPreElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const previewScroll = useRef<HTMLDivElement>(null);
  const editStart = useRef({ top: 0, left: 0 });
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [matchIndex, setMatchIndex] = useState(-1);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchLine = useRef<HTMLPreElement>(null);
  const searchMatch = useRef<HTMLSpanElement>(null);
  const highlighter = useRef<Worker | undefined>(undefined);
  const originalText = useMemo(
    () => result?.text.replace(/\r\n?/g, "\n") ?? "",
    [result],
  );
  const dirty = editing && !!result && text !== originalText;
  const content = editing ? text : (result?.text ?? "");
  const matches = useMemo(() => {
    if (!searchOpen || !search) return [];
    const literal = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const offsets: number[] = [];
    const pattern = new RegExp(literal, "giu");
    for (const match of content.matchAll(pattern)) offsets.push(match.index);
    return offsets;
  }, [content, search, searchOpen]);
  const matchStart = matches[matchIndex];
  const matchEnd = matchStart + search.length;
  const lineStart =
    matchStart === undefined
      ? 0
      : content.lastIndexOf("\n", matchStart - 1) + 1;
  const matchTop =
    matchStart === undefined
      ? 0
      : (content.slice(0, lineStart).match(/\n/g)?.length ?? 0) * LINE_HEIGHT;

  const syncEditorScroll = (top: number, left: number) => {
    if (editorHl.current) {
      editorHl.current.scrollTop = top;
      editorHl.current.scrollLeft = left;
    }
    if (editorLineNumbers.current) editorLineNumbers.current.scrollTop = top;
    if (searchLine.current)
      searchLine.current.style.translate = `${-left}px ${-top}px`;
  };
  useLayoutEffect(() => {
    if (!editing || !editor.current) return;
    const textarea = editor.current;
    const firstLine = Math.floor(
      Math.max(0, editStart.current.top) / LINE_HEIGHT,
    );
    const linesAbove = textarea.value.split("\n", firstLine);
    const offset = firstLine ? linesAbove.join("\n").length + 1 : 0;
    textarea.setSelectionRange(offset, offset);
    textarea.focus({ preventScroll: true });
    textarea.scrollTop = editStart.current.top;
    textarea.scrollLeft = editStart.current.left;
  }, [editing]);
  useLayoutEffect(() => {
    const textarea = editor.current;
    if (textarea) syncEditorScroll(textarea.scrollTop, textarea.scrollLeft);
  }, [editing, editHtml, text]);
  useLayoutEffect(() => {
    if (matchStart === undefined) return;
    const textarea = editor.current;
    if (editing && textarea && searchMatch.current && searchLine.current) {
      const line = searchLine.current.getBoundingClientRect();
      const match = searchMatch.current.getBoundingClientRect();
      const left = match.left - line.left;
      const right = left + match.width;
      const top = matchTop + parseFloat(getComputedStyle(textarea).paddingTop);
      textarea.setSelectionRange(matchStart, matchEnd);
      if (
        top < textarea.scrollTop ||
        top + LINE_HEIGHT > textarea.scrollTop + textarea.clientHeight
      )
        textarea.scrollTop = top - (textarea.clientHeight - LINE_HEIGHT) / 2;
      const gutter = parseFloat(getComputedStyle(textarea).paddingLeft);
      if (
        left < textarea.scrollLeft + gutter ||
        right > textarea.scrollLeft + textarea.clientWidth
      )
        textarea.scrollLeft =
          left -
          Math.max(gutter, (textarea.clientWidth + gutter - match.width) / 2);
      syncEditorScroll(textarea.scrollTop, textarea.scrollLeft);
    } else if (previewScroll.current) {
      const scroll = previewScroll.current;
      const body = scroll.querySelector<HTMLElement>('[aria-label="文件内容"]');
      scroll.scrollTop = (body?.offsetTop ?? 0) + matchTop;
    }
  }, [editing, matchStart, matchEnd, matchTop]);
  useEffect(() => () => highlighter.current?.terminate(), []);
  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);
  useEffect(() => {
    if (!editing || !result) {
      setEditHtml(null);
      highlighter.current?.terminate();
      highlighter.current = undefined;
      return;
    }
    const language = languageFor(file.path, result.text);
    if (!language || new TextEncoder().encode(text).length > HIGHLIGHT_LIMIT) {
      setEditHtml(null);
      return;
    }
    let worker = highlighter.current;
    if (!worker) {
      worker = new Worker(new URL("./highlight.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = (event) =>
        setEditHtml(
          typeof event.data?.html === "string" ? event.data.html : null,
        );
      worker.onerror = () => setEditHtml(null);
      highlighter.current = worker;
    }
    const timer = setTimeout(
      () => worker!.postMessage({ text, language }),
      150,
    );
    return () => clearTimeout(timer);
  }, [editing, result, text, file.path]);
  useEffect(() => {
    const requestId = crypto.randomUUID();
    let active = true;
    setResult(null);
    setError("");
    setCopyState("");
    setEditing(false);
    setText("");
    setSaving(false);
    setStatus("");
    setOverwriteAsk(false);
    setCloseAsk(false);
    setSearchOpen(false);
    setSearch("");
    setMatchIndex(-1);
    void api<PreviewResult>(
      "files:preview",
      requestId,
      file.sessionId,
      file.path,
    )
      .then((value) => {
        if (active) setResult(value);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    panel.current?.focus();
    return () => {
      active = false;
      void api("files:preview-cancel", requestId).catch(() => {});
    };
  }, [file]);
  const save = async (force: boolean) => {
    if (!result || saving) return;
    setSaving(true);
    setStatus("");
    try {
      const r = await api<{ mtime: number | null }>(
        "files:save",
        file.sessionId,
        file.path,
        text,
        result.mtime ?? null,
        force,
      );
      setResult({
        ...result,
        text,
        mtime: r.mtime,
        bytesRead: new TextEncoder().encode(text).length,
      });
      setOverwriteAsk(false);
      setStatus("已保存");
    } catch (e) {
      const message = (e as Error).message;
      if (message.includes("已被外部修改")) {
        setOverwriteAsk(true);
        setStatus("");
      } else {
        setOverwriteAsk(false);
        setStatus("保存失败：" + message);
      }
    } finally {
      setSaving(false);
    }
  };
  const requestClose = () => {
    if (dirty) setCloseAsk(true);
    else onClose();
  };
  const openSearch = () => {
    if (searchOpen) {
      searchInput.current?.focus();
      searchInput.current?.select();
    } else setSearchOpen(true);
  };
  const closeSearch = () => {
    setSearchOpen(false);
    setMatchIndex(-1);
    (editor.current ?? panel.current)?.focus({ preventScroll: true });
  };
  const moveMatch = (direction: number) => {
    if (!matches.length) return;
    setMatchIndex((index) =>
      index < 0
        ? direction > 0
          ? 0
          : matches.length - 1
        : (index + direction + matches.length) % matches.length,
    );
  };
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (maximized || !panel.current) return;
    e.preventDefault();
    const startW = panel.current.offsetWidth,
      startH = panel.current.offsetHeight,
      startX = e.clientX,
      startY = e.clientY;
    const move = (ev: PointerEvent) => {
      const next = clampSize(
        startW + ev.clientX - startX,
        startH + ev.clientY - startY,
      );
      setSize(next);
      localStorage.setItem(SIZE_KEY, JSON.stringify(next));
    };
    const up = () => {
      document.body.classList.remove("resizing-preview");
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
    };
    document.body.classList.add("resizing-preview");
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up, { once: true });
  };
  return (
    <div
      className={
        "overlay preview-overlay" + (maximized ? " preview-overlay-max" : "")
      }
    >
      <div
        ref={panel}
        tabIndex={-1}
        className={maximized ? "file-preview maximized" : "file-preview"}
        style={
          maximized || !size ? undefined : { width: size.w, height: size.h }
        }
        role="dialog"
        aria-modal="true"
        aria-labelledby="preview-title"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            if (searchOpen) closeSearch();
            else if (closeAsk) setCloseAsk(false);
            else requestClose();
          }
          if (
            result &&
            (e.ctrlKey || e.metaKey) &&
            e.key.toLowerCase() === "f"
          ) {
            e.preventDefault();
            openSearch();
          }
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            if (editing && dirty && !saving && !overwriteAsk) void save(false);
          }
          if (e.key === "Tab") {
            const buttons = panel.current!.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled)",
            );
            const first = buttons[0],
              last = buttons[buttons.length - 1];
            if (
              e.shiftKey &&
              (document.activeElement === first ||
                document.activeElement === panel.current)
            ) {
              e.preventDefault();
              last.focus();
            } else if (
              !e.shiftKey &&
              (document.activeElement === last ||
                document.activeElement === panel.current)
            ) {
              e.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <div
          className="preview-heading"
          onDoubleClick={(e) => {
            if (!(e.target as HTMLElement).closest("button"))
              setMaximized((m) => !m);
          }}
        >
          <FileText size={22} />
          <div>
            <h2 id="preview-title">
              {file.path.split("/").at(-1)}{" "}
              <span>{editing ? "编辑模式" : "只读预览"}</span>
            </h2>
            <p title={file.path}>
              {file.source} · {file.path}
            </p>
          </div>
          {editing ? (
            <button
              title={dirty ? "保存修改（Ctrl+S）" : "没有需要保存的修改"}
              disabled={!dirty || saving || overwriteAsk}
              onClick={() => void save(false)}
            >
              {saving ? (
                <LoaderCircle size={15} className="preview-spinner" />
              ) : (
                <Save size={15} />
              )}
              {saving ? "保存中…" : "保存"}
            </button>
          ) : (
            <button
              title={
                result?.truncated
                  ? "文件较大（超过 1 MiB），暂不支持编辑保存"
                  : "编辑文件内容"
              }
              disabled={!result || result.truncated}
              onClick={() => {
                if (!result) return;
                setText(originalText);
                setStatus("");
                const scroll = previewScroll.current;
                const body = scroll?.querySelector<HTMLElement>(
                  '[aria-label="文件内容"]',
                );
                editStart.current = {
                  top: (scroll?.scrollTop ?? 0) - (body?.offsetTop ?? 0),
                  left: scroll?.scrollLeft ?? 0,
                };
                setMatchIndex(-1);
                setEditing(true);
              }}
            >
              <Pencil size={15} />
              编辑
            </button>
          )}
          <button
            title="搜索（Ctrl+F）"
            aria-label="搜索"
            disabled={!result}
            onClick={openSearch}
          >
            <Search size={15} />
          </button>
          <button
            disabled={!result}
            onClick={() => {
              void navigator.clipboard
                .writeText(editing ? text : result!.text)
                .then(() => setCopyState("已复制"))
                .catch(() => setCopyState("复制失败，请选择文本后复制"));
            }}
          >
            <Copy size={15} />
            {copyState === "已复制" ? "已复制" : "复制全部"}
          </button>
          <button
            title={
              maximized
                ? "还原窗口（双击标题栏同样生效）"
                : "最大化窗口（双击标题栏同样生效）"
            }
            onClick={() => setMaximized((m) => !m)}
          >
            {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          <button title="关闭预览" onClick={requestClose}>
            <X size={19} />
          </button>
        </div>
        {result?.truncated && (
          <div className="preview-notice">
            文件较大，仅显示文件开头（最多 1
            MiB）；编辑已禁用，复制仅包含当前显示的内容。
          </div>
        )}
        {overwriteAsk && (
          <div className="preview-notice preview-confirm">
            文件在打开后已被外部修改。覆盖保存将丢弃外部修改。
            <button onClick={() => setOverwriteAsk(false)}>取消</button>
            <button onClick={() => void save(true)}>覆盖保存</button>
          </div>
        )}
        {searchOpen && (
          <div className="preview-search">
            <input
              ref={searchInput}
              aria-label="搜索文件内容"
              placeholder="搜索…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setMatchIndex(-1);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  moveMatch(e.shiftKey ? -1 : 1);
                }
              }}
            />
            <span role="status">
              {search &&
                (matches.length
                  ? `${matchIndex + 1} / ${matches.length}`
                  : "无匹配")}
            </span>
            <button disabled={!matches.length} onClick={() => moveMatch(-1)}>
              上一处
            </button>
            <button disabled={!matches.length} onClick={() => moveMatch(1)}>
              下一处
            </button>
            <button onClick={closeSearch} title="关闭搜索">
              Esc
            </button>
          </div>
        )}
        {closeAsk && (
          <div className="preview-notice preview-confirm">
            有未保存的修改，确定关闭？
            <button onClick={() => setCloseAsk(false)}>继续编辑</button>
            <button onClick={onClose}>放弃修改并关闭</button>
          </div>
        )}
        {error ? (
          <div className="preview-message" role="alert">
            读取失败：{error}
          </div>
        ) : result && editing ? (
          <div className="preview-editor-stack">
            <pre
              ref={editorLineNumbers}
              className="preview-line-numbers"
              aria-hidden="true"
            >
              {text
                .split("\n")
                .map((_, i) => i + 1)
                .join("\n")}
            </pre>
            {editHtml !== null && (
              <pre
                ref={editorHl}
                className="preview-editor-hl"
                aria-hidden="true"
                style={composing ? { visibility: "hidden" } : undefined}
                dangerouslySetInnerHTML={{ __html: editHtml + "\n" }}
              />
            )}
            {matchStart !== undefined && (
              <div className="preview-editor-search-mark" aria-hidden="true">
                <pre ref={searchLine} style={{ top: matchTop }}>
                  {text.slice(lineStart, matchStart)}
                  <span ref={searchMatch}>
                    {text.slice(matchStart, matchEnd)}
                  </span>
                </pre>
              </div>
            )}
            <textarea
              ref={editor}
              className={
                "preview-editor" +
                (editHtml !== null ? " preview-editor-over" : "") +
                (composing ? " preview-editor-composing" : "")
              }
              aria-label="文件内容编辑区"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setMatchIndex(-1);
              }}
              onScroll={(e) => {
                syncEditorScroll(
                  e.currentTarget.scrollTop,
                  e.currentTarget.scrollLeft,
                );
              }}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              spellCheck={false}
            />
          </div>
        ) : result ? (
          <div className="preview-scroll" ref={previewScroll}>
            <pre className="preview-readonly-line-numbers" aria-hidden="true">
              {result.text
                .split("\n")
                .map((_, i) => i + 1)
                .join("\n")}
            </pre>
            <HighlightedText text={result.text} path={file.path} />
            {!result.text && <div className="preview-message">此文件为空</div>}
          </div>
        ) : (
          <div className="preview-message">
            <LoaderCircle size={20} className="preview-spinner" />
            正在读取文件…
          </div>
        )}
        <div className="preview-footer">
          <span>
            UTF-8 · {editing ? "可编辑" : "只读"}
            {result
              ? ` · 已读取 ${result.bytesRead.toLocaleString()} 字节`
              : ""}
          </span>
          <span role="status">
            {status ||
              (dirty
                ? "有未保存的修改 · Ctrl+S 保存"
                : copyState || "Esc 关闭")}
          </span>
        </div>
        {!maximized && (
          <div className="preview-resize-handle" onPointerDown={startResize}>
            <span />
          </div>
        )}
      </div>
    </div>
  );
}

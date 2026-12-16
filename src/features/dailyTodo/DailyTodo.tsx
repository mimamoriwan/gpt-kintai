import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Pencil, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { formatTime, todayJst } from "../../lib/format";
import { accessDay, type Command, type DailyTodoDay } from "./api";
import "./dailyTodo.css";

type Props = { uid: string; submitted: boolean; onReport?: (date: string) => void };

export function DailyTodo(props: Props) {
  const { locale } = useI18n();
  const ja = locale === "ja";
  const [today, setToday] = useState(todayJst());
  const [history, setHistory] = useState("");
  const date = history || today;
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const tick = () => { if (!saving) setToday(todayJst()); };
    const timer = window.setInterval(tick, 30000);
    window.addEventListener("focus", tick);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", tick); };
  }, [saving]);
  return <div className="page day-list">
    <header>
      <h1>{history ? (ja ? "過去のTo Do" : "历史待办") : (ja ? "今日のTo Do" : "今日待办")}</h1>
      <div className="day-list-date">
        <input type="date" aria-label={ja ? "To Doの日付" : "待办日期"} max={today} value={date} disabled={saving}
          onChange={e => { const value = e.target.value; if (value && value <= today) setHistory(value === today ? "" : value); }} />
        {history && <button className="back-link" disabled={saving} onClick={() => setHistory("")}>{ja ? "今日に戻る" : "返回今天"}</button>}
      </div>
    </header>
    <Day key={date} {...props} date={date} readOnly={!!history} saving={saving} setSaving={setSaving} />
  </div>;
}

function Day({ uid, date, readOnly, submitted, onReport, saving, setSaving }: Props & {
  date: string; readOnly: boolean; saving: boolean; setSaving: (value: boolean) => void;
}) {
  const { locale } = useI18n();
  const ja = locale === "ja";
  const [day, setDay] = useState<DailyTodoDay>();
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [edit, setEdit] = useState("");
  const editVersion = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const writing = useRef(false);
  const reload = useCallback(async () => {
    if (writing.current) return;
    const sequence = ++request.current;
    try {
      const result = await accessDay(uid, date);
      if (request.current !== sequence) return;
      setDay(result);
      setError("");
    } catch {
      if (request.current === sequence) setError(ja ? "一覧を取得できませんでした。" : "无法加载待办列表。");
    }
  }, [uid, date, ja]);
  useEffect(() => {
    void reload();
    window.addEventListener("focus", reload);
    return () => { request.current++; window.removeEventListener("focus", reload); };
  }, [reload]);

  async function save(command: Command) {
    if (!day || writing.current || readOnly) return;
    writing.current = true;
    request.current++;
    setSaving(true);
    setError("");
    try {
      const version = command.action === "edit" ? editVersion.current : day.version;
      const next = await accessDay(uid, date, { version, command });
      setDay(next);
      if (command.action === "add" || command.action === "edit" || (command.action === "remove" && command.id === edit)) {
        setText("");
        setEdit("");
      }
    } catch (err) {
      const { code, details } = err as { code?: string; details?: { reason?: string } };
      if (code === "functions/aborted") {
        try { setDay(await accessDay(uid, date)); } catch { setDay(undefined); }
        if (command.action === "edit") setEdit("");
        setError(ja ? "別の操作で一覧が変わりました。内容を確認してください。" : "待办列表已变更，请核对。");
      } else if (details?.reason === "memo-changed") {
        setError(ja ? "業務メモが編集されたため、チェックを外せません。" : "工作记录已修改，无法取消勾选。");
      } else if (code === "functions/resource-exhausted") {
        setError(ja ? "1日100件まで、改行を含めて7,900文字までです。" : "每天最多100项，含换行符共7,900字。");
      } else {
        setError(ja ? "保存を確認できませんでした。再読み込みして確認してください。" : "无法确认保存结果，请刷新后核对。");
      }
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }
  const items = day?.items ?? [];
  const finished = items.filter(item => item.completedAt !== null).length;
  const label = edit ? (ja ? "予定を編集" : "编辑待办") : (ja ? "今日やること" : "今天要做的事");
  return <section className="card day-sheet" aria-busy={saving}>
    {!readOnly && <form onSubmit={e => {
      e.preventDefault();
      if (!text.trim()) return;
      input.current?.focus();
      void save(edit ? { action: "edit", id: edit, text } : { action: "add", text });
    }}>
      <input ref={input} aria-label={label} placeholder={label} autoComplete="off" enterKeyHint="done"
        value={text} maxLength={240} readOnly={saving} onChange={e => setText(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} />
      <button className="button primary" disabled={saving || !day || !text.trim()}>
        {edit ? "保存" : <><Plus size={18} />{ja ? "追加" : "添加"}</>}
      </button>
      {edit && <button type="button" aria-label={ja ? "編集をやめる" : "取消编辑"} disabled={saving} onClick={() => { setEdit(""); setText(""); }}><X size={18} /></button>}
    </form>}
    <div className="day-summary">
      <strong aria-live="polite">{day ? (ja ? `${items.length}件中 ${finished}件完了` : `共 ${items.length} 项，已完成 ${finished} 项`) : !error && (ja ? "読み込み中…" : "加载中…")}</strong>
      {saving && <small role="status">保存中…</small>}
      <button type="button" aria-label={ja ? "再読み込み" : "刷新"} disabled={saving} onClick={reload}><RefreshCw size={17} /></button>
    </div>
    {error && <p role="alert">{error}</p>}
    {day && !items.length && <p className="day-empty">{readOnly ? (ja ? "この日の記録はありません。" : "当天没有记录。") : (ja ? "今日の予定を1件ずつ追加してください。" : "请逐条添加今天的待办事项。")}</p>}
    <ul>{items.map(item => {
      const done = item.completedAt !== null;
      return <li key={item.id} className={done ? "is-complete" : ""}>
        <label>
          <input type="checkbox" checked={done} disabled={readOnly || saving || !!edit}
            aria-label={item.text} onChange={() => void save({ action: "check", id: item.id, done: !done, locale })} />
          <span>{item.text}</span>
        </label>
        {item.completedAt !== null ? <time>{formatTime(new Date(item.completedAt))} {ja ? "完了" : "完成"}</time> : !readOnly && <>
          <button aria-label={`${ja ? "編集" : "编辑"} ${item.text}`} disabled={saving || !!text} onClick={() => {
            editVersion.current = day!.version;
            setEdit(item.id); setText(item.text); input.current?.focus();
          }}><Pencil size={17} /></button>
          <button aria-label={`${ja ? "削除" : "删除"} ${item.text}`} disabled={saving || !!edit} onClick={() => {
            if (window.confirm(ja ? `「${item.text}」を削除しますか？` : `确定删除“${item.text}”吗？`)) void save({ action: "remove", id: item.id });
          }}><Trash2 size={17} /></button>
        </>}
      </li>;
    })}</ul>
    <footer>
      {!readOnly && <p>{submitted
        ? (ja ? "チェックは業務メモに反映されます。提出済みの日報本文は変わりません。" : "勾选仅更新工作记录，不会修改已提交的日报正文。")
        : (ja ? "チェックした項目だけが日報の業務メモに入ります。" : "只有已勾选的事项会加入日报的工作记录。")}</p>}
      {onReport && <button className="back-link" disabled={saving} onClick={() => onReport(date)}>{ja ? "この日の日報を開く" : "打开当天日报"}<ArrowRight size={18} /></button>}
    </footer>
  </section>;
}

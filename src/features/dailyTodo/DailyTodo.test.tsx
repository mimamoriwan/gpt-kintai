import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DailyTodo } from "./DailyTodo";
import { accessDay } from "./api";
import { todayJst } from "../../lib/format";

vi.mock("./api", () => ({ accessDay: vi.fn() }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ locale: "ja" }) }));
const api = vi.mocked(accessDay);
const item = { id: "one", text: "見積を確認", completedAt: null };
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("今日のTo Do", () => {
  it("adds a line, checks and unchecks it, then opens the correct report", async () => {
    const open = vi.fn();
    api.mockResolvedValueOnce({ version: 0, items: [] })
      .mockResolvedValueOnce({ version: 1, items: [item] })
      .mockResolvedValueOnce({ version: 2, items: [{ ...item, completedAt: Date.now() }] })
      .mockResolvedValueOnce({ version: 3, items: [item] });
    render(<DailyTodo uid="me" submitted={false} onReport={open} />);
    await screen.findByText("0件中 0件完了");
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: item.text } });
    expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(false);
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("追加"));
    const box = await screen.findByRole("checkbox");
    expect(input).toHaveValue("");
    fireEvent.click(box);
    await screen.findByText("1件中 1件完了");
    expect(box).toBeChecked();
    expect(api).toHaveBeenLastCalledWith("me", todayJst(), { version: 1, command: { action: "check", id: "one", done: true, locale: "ja" } });
    fireEvent.click(box);
    await waitFor(() => expect(box).not.toBeChecked());
    fireEvent.click(screen.getByText("この日の日報を開く"));
    expect(open).toHaveBeenCalledWith(todayJst());
  });
  it("keeps the text on failure and shows a read-only history by date", async () => {
    api.mockResolvedValueOnce({ version: 0, items: [] }).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ version: 1, items: [item] });
    render(<DailyTodo uid="me" submitted />);
    await screen.findByText("0件中 0件完了");
    expect(screen.getByText(/提出済み/)).toBeVisible();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "再入力不要" } });
    fireEvent.click(screen.getByText("追加"));
    await screen.findByRole("alert");
    expect(screen.getByRole("textbox")).toHaveValue("再入力不要");
    fireEvent.change(screen.getByLabelText("To Doの日付"), { target: { value: "2025-01-01" } });
    expect(await screen.findByRole("checkbox")).toBeDisabled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(api).toHaveBeenLastCalledWith("me", "2025-01-01");
  });
});

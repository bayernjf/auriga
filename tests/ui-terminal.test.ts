import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalWriter } from "../src/ui/terminal.js";
import { createTheme, plainTheme } from "../src/ui/theme.js";

class FakeStream {
  readonly chunks: string[] = [];
  write(text: string): boolean {
    this.chunks.push(text);
    return true;
  }
  get text(): string {
    return this.chunks.join("");
  }
}

function writerFor(theme = plainTheme(), interactive = true) {
  const stream = new FakeStream();
  const writer = new TerminalWriter(stream as unknown as NodeJS.WritableStream, theme, { interactive });
  return { stream, writer };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("TerminalWriter", () => {
  it("appends plain text when it is not interactive", () => {
    const { stream, writer } = writerFor(plainTheme(), false);
    writer.startSpinner("thinking");
    writer.line("hello");
    writer.stopSpinner();
    expect(stream.text).toBe("hello\n");
    expect(writer.spinning).toBe(false);
  });

  it("never animates on a pipe but still writes notes", () => {
    const { stream, writer } = writerFor(plainTheme(), false);
    writer.note("quiet");
    expect(stream.text).toBe("quiet\n");
  });

  it("draws a spinner frame and clears it before the next write", () => {
    const { stream, writer } = writerFor();
    writer.startSpinner("thinking");
    expect(writer.spinning).toBe(true);
    expect(stream.text).toContain("thinking");
    stream.chunks.length = 0;
    writer.line("done");
    expect(stream.text).toBe("\r\u001b[2Kdone\n");
    // The line write already cleared the frame; stopping has nothing left to erase.
    writer.stopSpinner();
    expect(stream.text).toBe("\r\u001b[2Kdone\n");
  });

  it("does not clear a line it never drew", () => {
    const { stream, writer } = writerFor();
    writer.line("one");
    writer.line("two");
    expect(stream.text).toBe("one\ntwo\n");
  });

  it("keeps one timer across a label change and counts the wait", () => {
    vi.useFakeTimers();
    const { stream, writer } = writerFor();
    writer.startSpinner("thinking");
    writer.startSpinner("run_shell");
    stream.chunks.length = 0;
    vi.advanceTimersByTime(80 * 3);
    expect(stream.text).not.toContain("thinking");
    expect(stream.text).toContain("run_shell");
    expect(stream.text).toContain("0.2s");
    writer.stopSpinner();
    expect(writer.spinning).toBe(false);
    const before = stream.chunks.length;
    vi.advanceTimersByTime(80 * 5);
    expect(stream.chunks).toHaveLength(before);
  });

  it("uses ASCII frames for an ASCII theme", () => {
    const { stream, writer } = writerFor(createTheme({ color: false, unicode: false }));
    writer.startSpinner("thinking");
    expect(stream.text).toContain("- thinking");
    writer.stopSpinner();
  });

  it("clears the screen only when it owns a terminal", () => {
    const tty = writerFor();
    tty.writer.clearScreen();
    expect(tty.stream.text).toBe("\u001b[2J\u001b[H");

    const pipe = writerFor(plainTheme(), false);
    pipe.writer.clearScreen();
    expect(pipe.stream.text).toBe("");
  });
});

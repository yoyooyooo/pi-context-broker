import { mock } from "bun:test";

// Keep transcript state tests independent of the optional host TUI package.
// Actual Pi rendering is exercised by the native terminal verification.
class Text {
  constructor(readonly text: string, _x: number, _y: number, readonly background?: (text: string) => string) {}
  render() { return this.text.split("\n").map(line => this.background?.(line) ?? line); }
  invalidate() {}
}

mock.module("../../src/host-text", () => ({ hostTextComponent: async () => Text }));

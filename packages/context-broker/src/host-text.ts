export type HostTextComponent = { render(width: number): string[]; invalidate(): void };
export type HostTextConstructor = new (text: string, paddingX: number, paddingY: number, background?: (text: string) => string) => HostTextComponent;

export async function hostTextComponent(): Promise<HostTextConstructor> {
  const packageName = "@earendil-works/pi-tui";
  // The running Pi host supplies its TUI package.
  const tui = await import(packageName) as { Text: HostTextConstructor };
  return tui.Text;
}

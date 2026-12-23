export const confirm = async (title: string, text: string, _yes: string): Promise<boolean> =>
  window.confirm(`${title}\n\n${text}`);

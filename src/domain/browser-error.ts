/** Takes emails and what follows a question mark out of a browser error, because an address can carry a token. */
export const cleanText = (text: string): string =>
  text.replace(/\?[^\s)'"]*/g, '?…').replace(/[^\s@()<>]+@[^\s@()<>]+\.[a-z]{2,}/gi, '[email]');

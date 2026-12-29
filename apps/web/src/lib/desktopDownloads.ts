import { getMessages, msg } from "gt-react";

/**
 * Hands a file to the desktop app, which asks where to save it and then shows its progress.
 * False when the page has to save the file itself.
 */
export async function downloadToDisk(url: string, name: string): Promise<boolean> {
  const downloads = typeof window === "undefined" ? undefined : window.desktopBridge?.downloads;
  if (!downloads || !/^https?:/i.test(url)) return false;
  const result = await downloads.start({ url, name });
  if (result === "started" || result === "cancelled") return true;
  const m = await getMessages();
  throw new Error(
    result === "web-page"
      ? m(msg("This link returned a web page instead of media. Open the original URL."))
      : m(msg("The file could not be fetched. Check the connection and try again.")),
  );
}

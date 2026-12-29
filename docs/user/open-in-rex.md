# Open in Rex

The **Open in…** button can open a thread's folder in [Rex](https://www.superlogical.com/rex/docs), a
terminal multiplexer, in the Rex app on the Mac you are using. The shell runs on the machine
that hosts the project, so it works for remote environments too.

Choose **Rex** in the menu beside the button first. As with an editor, that only makes Rex the
button's target. Then click the button or press `mod+o` to open the folder. This device remembers
the choice until you pick an editor.

## What it needs

- The T3 desktop app on a Mac with Rex for Mac installed. In a browser, the entry says to open it
  from the desktop app. The mobile app has no Rex entry.
- Rex on the machine that hosts the project, with its server running. When it is missing or
  stopped, the entry says why instead of opening.
- That machine in the Mac's Rex host list, so the Rex app can show its sessions.
- Remote Control turned on in the Mac's Rex app, under Settings → General. Without it, Rex
  refuses to show the session.

If the Rex app isn't running, T3 starts it.

## Sessions

Each project folder gets one Rex session, named after the folder. Opening it again, from this
Mac or another, goes back to the same session while it is open. If you closed it, T3 starts a
new one.

A session that never reached a Rex app, for example because the Mac couldn't find it, is closed
again within about 30 seconds. One you can see in Rex stays until you close it.

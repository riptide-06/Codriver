# Issue log

From real use on a Mac. Newest report first. Status is one of: fixed (in the build named), changed (a fix went in but nobody has confirmed it on a Mac), open.

## Report 1, Dec 31 2026, first run of build mac-2

| # | What was reported | Status | Notes |
|---|---|---|---|
| 1 | With the strip closed, its replies cannot be read. Wants each reply in its own floating window that goes away after about 30 seconds. Likes the transcript behind the arrow. | changed, mac-3 | Replies now float above the strip for 30 seconds, and notices for 8. Hidden while the strip is open. |
| 2 | The mic picks up background noise, and misses speech unless it is loud and direct. | changed, mac-3 | The system noise filter is now on for Mac and Windows. Untested on a real mic. If it is still off, next is a sensitivity setting and a push-to-talk key. |
| 3 | The pointer cannot be seen. It opens things with no visual aid. Look at how Clicky does it. | changed, mac-3 | Read Clicky's overlay (MIT). Same kind of window as ours. Theirs flies on a curve, frame by frame, over 0.6 to 1.4 seconds. Ours was a straight move of 0.1 to 0.4 seconds, too quick to see. Now a curved, eased flight of 0.4 to 0.95 seconds with a slight swell, a larger pointer, and it stays on screen for 90 seconds after it last moved. |
| 4 | Text appeared all at once instead of being typed. Actions are slow, like Claude in Chrome. The pointer jumps instead of gliding. | part changed, mac-3 | Long text now goes in a sentence at a time. Pointer: see 3. Speed: open, see 5. |
| 5 | Feels like Claude in Chrome for the desktop, same speed. | open | Every step waits on a full Claude round trip. Not built yet: commands that need no model, the fast Haiku lane that reads the screen as text, and acting while Claude is still answering. This is the largest piece of work left. Small step in mac-3: Claude is told to batch several steps per look. |
| 6 | The mute button does not change colour or say Muted. | open, cannot reproduce | The code turns it red and adds the word Muted, and it does so in our render. Need a screenshot of the strip while muted. |
| 7 | Asked it to work in the doc while he worked elsewhere. It pulled him back to the doc. | open | On a Mac it has no way yet to click or type in a window without bringing it forward. Windows has a helper for this. The Mac needs its own, built on the accessibility interface. |
| 8 | Quitting with Ctrl+Shift+Q shows a JavaScript error every time. | fixed, mac-3 | It tried to hide the pointer after its window was already closed. |
| 9 | Seems to use command-line style actions instead of working on the screen. | changed, mac-3 | Claude was told to prefer shortcuts and direct links. Now told to work with the pointer where the person can watch. |

## Known before any report

- Fixed in mac-3: after Esc twice, a request that was already being spoken when you pressed it could start up about half a second later. Speech that began before a hard stop is now dropped. This was the cause of the extra action after Esc twice in the tests.
- Intel Macs have no build.
- First launch needs Open Anyway in System Settings, because there is no paid Apple developer signature.

# Codriver

A coworker for your computer. It watches your screen while you work, talks with you out loud, points at things, and works beside you with a pointer of its own. Your mouse and keyboard stay yours.

It runs on the Claude plan you already pay for. Hearing, speaking and screen watching happen on your own computer for free.

![Codriver asking before it sends a message](docs/asking.png)

## Set it up

**Windows:** double-click `Start Codriver.cmd`. The first run downloads Node into this folder (nothing is installed system-wide), installs the app and gets the speech models, about 240 MB. After that the same file just starts it. To use your Claude plan, double-click `Sign in to Claude.cmd` once.

**Mac:** download `Codriver.dmg` from the repo's Releases page, open it and drag Codriver into Applications. The first time, macOS will say it cannot verify the app, because this build has no paid Apple developer signature: open System Settings > Privacy & Security and press Open Anyway, once. On first launch the app downloads its speech models itself (about 235 MB). Sign in to your Claude plan from Settings. The disk image is built and launch-checked on a real Mac by the workflow in `.github/workflows/mac.yml`, which runs when a commit message contains `[mac]`.

**Linux, or a Mac that already has Node 22 or newer:**

```bash
npm install
npm run setup     # downloads the free speech models once, about 240 MB
npm start
```

`npm run setup -- --large` adds a larger speech model (460 MB). In our test of 136 spoken commands it was no more accurate than the default and took three times as long, so most people will not need it.

Then in Settings:

1. **API credits.** Max comes with $100 a month and Ultra with $200. On claude.ai open Settings, Billing, API credits, and link a Console account. Make a key there and paste it in. [How the credits work](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers)
2. **Claude plan.** On Windows run `Sign in to Claude.cmd`. Elsewhere run `claude auth login` in a terminal. Then press Test.
3. **Monthly API credit.** Set it to match your plan.

On a Mac, allow Screen Recording, Microphone and Accessibility when asked, then restart the app. While you run it from source they are listed under the name Electron.

## Keep it free

- Do not put a payment card on the Console account you link. When the credit runs out, requests simply stop until next month.
- On claude.ai, Settings, Usage, keep usage credits turned off. If they are on, Claude Code can spend them once your plan runs out. Codriver stops as soon as it sees that happen, but off is safer.
- Codriver also keeps its own count and stops a dollar short of your monthly credit.
- It ignores any `ANTHROPIC_API_KEY` in your shell, in case that one belongs to an account that bills you.

## Use it

| | |
|---|---|
| Start or pause | Ctrl+Shift+Space (Cmd on a Mac), or the first button on the strip |
| Talk | Just talk. Or open the strip and type |
| Let it drive | "Take the wheel", or press Drive |
| Take it back | "My turn", or press Ride |
| Stop right now | **Press Esc twice**, or Ctrl+Shift+Backspace. You can also say "stop" |
| Mute the mic | Ctrl+Shift+M |
| Quit completely | Ctrl+Shift+Q (the Control key on a Mac too, because Cmd+Shift+Q is the Mac's own log out), or Quit in the open strip, or the tray icon. Nothing keeps running after that |

It starts in **Ride**: it can look, talk and draw on your screen, and cannot touch anything. In **Drive** it can click and type.

## Working beside you

The windows are clear glass: almost no colour, a thin bright rim and white text. While it is running, the app blurs the part of the screen behind each window itself, so the frosted look does not depend on your version of Windows. While paused there is no picture to blur, so the glass turns a little darker instead. The switch is under Look in Settings. On Linux the blur is off, because Linux cannot keep the app's own windows out of the picture.

In Drive it has its own blue pointer with its name on it. You watch that pointer glide and click while your own mouse stays where your hand is.

- **On Windows** it presses buttons, ticks boxes and fills empty text boxes through the accessibility layer, in the background. Your pointer does not move and your window keeps the keyboard.
- **Where an app does not support that** (and on Mac and Linux for now), it waits for a moment when your hands are still, borrows the real pointer for a few hundredths of a second, and puts it back exactly where it was.
- **Typing and shortcuts need the keyboard.** It waits for a pause in your typing, uses the keyboard in its own window, and hands it back. If you were typing a moment ago it hands it back right away.
- Dragging needs the real pointer for the whole drag.

Two apps cannot both have the keyboard at once, so when you are both typing it takes turns with you in the gaps. That is a limit of the operating system.

Short commands are handled on your computer and cost nothing: stop, scroll down, go back, next tab, new tab, clear that, fuel check.

## What it will not do without a yes

Send, post, submit, pay, buy, delete, sign, accept terms, share, or change account settings. Three separate things enforce that:

1. Claude is told to ask first.
2. A second, cheaper model looks at what is under the pointer before every click. (Off when you use your plan only.)
3. Fixed rules in `src/main/gate.ts` that no model can talk its way around. They catch the keys that send, delete and close, and they refuse to type card numbers, Social Security numbers and secret keys at all.

It can still make mistakes, and a web page can try to trick it. Do not leave it driving while you are away.

## What leaves your computer

- **Pictures of your screen** go to Anthropic when it looks (only after something changed and settled) and when you ask it something. Nothing is saved to disk here.
- **Your words** go as text. The audio never leaves.
- While a window with a private word in its title is open (1Password, Incognito and so on), no pictures are sent. Add your bank in Settings.

## How it works

```
mic -> speech detector -> words -+
                                 |      +-> speech, sentence by sentence
screen -> did it change? -> look +-> Claude -> drawings on the screen
                                 |      +-> safety gate -> mouse and keyboard
                      short notes+
```

1. **Eyes** (`src/ui/sensor.ts`, `src/main/eyes.ts`). The screen streams into a hidden window at 8 frames a second. Four times a second it shrinks the picture to 96 by 54 dots and compares it with the last one Claude saw. No change means no call and no cost.
2. **Watching** (`src/main/brain/prompt.ts`). When something did change, Haiku gets one picture and writes one line about it. Those lines are its memory. They are far cheaper to resend than pictures.
3. **Ears and voice** (`src/main/voice-process.ts`). Speech becomes text on your computer. While it talks or drives, a second listener waits only for "stop".
4. **The session** (`src/main/session.ts`). The loop that ties it together. Your question goes to Claude with a fresh picture and the recent notes. Each step runs as soon as Claude finishes writing it.
5. **Two engines** (`src/main/brain/api.ts`, `src/main/brain/plan.ts`). One uses your API key. The other drives the Claude Code you are signed in to, with files, shell and everything else switched off. Both act only through the session, so both hit the same gate.
6. **Hands** (`src/main/hands.ts`). Before every tiny step of a move it checks whether the pointer is where it left it. If not, that is your hand, and it lets go.
7. **Fuel** (`src/main/fuel.ts`). Counts every call at the published prices and splits the month's credit over the weeks that are left.

Good first things to change: the prompts, the list of short commands in `reflex.ts`, and the rules in `gate.ts`.

## What it is not

- **Not instant.** Claude has no live voice or video model for developers, so every answer is a full round trip. Anthropic's own docs say computer use can be too slow for real-time work.
- **Not proven on a Mac or Windows yet.** The tests run the real app on a Linux desktop. The Windows start file and the background clicking were written without a Windows machine to run them on. They have been checked for syntax only, and the app falls back to borrowing the pointer if the helper fails.
- **English only** for now, because of the speech recognition model.
- **"Stop" is not certain over its own voice.** In testing, one "stop" at full volume was caught 21 times out of 25. With nothing playing it caught every one. Esc twice always works.

## Tests

```bash
npm test            # rules for money, safety and speech
npm run e2e         # the whole app on a virtual Linux desktop, with a stand-in for Claude
npm run e2e -- --plan        # the same, through the real Claude Code program
npm run e2e -- --plan-only
```

The end-to-end test needs `xvfb openbox picom pulseaudio xdotool imagemagick`. No account is used and nothing is spent.

## If you share it

Tell people to bring their own API key, or their own Claude Code that they signed in to themselves. Do not add a "Sign in with Claude" button or handle anyone's login. Anthropic does not allow that in other people's apps. [The rules](https://code.claude.com/docs/en/legal-and-compliance)

## Credits

Code: MIT. Speech runs on [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache 2.0). Models are downloaded separately and keep their own licenses: Parakeet TDT 0.6B v2 by NVIDIA (CC BY 4.0), Moonshine by Useful Sensors (MIT), Silero VAD (MIT), Supertonic 3 by Supertone (OpenRAIL-M, which has use restrictions). Font: Inter (OFL).

Codriver is an independent project. It is not made or endorsed by Anthropic or OpenAI.

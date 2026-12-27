# usage-band

[한국어](README.ko.md)

Shows Claude, Gemini (Antigravity CLI) and Codex usage above the Claude Code prompt.

![Two rows above the prompt: 5-hour and weekly limits and context, for Claude and Gemini](assets/screenshot.png)

In a terminal:

```
CL  5h ■□□□□ 23% · 2h   7d ■■□□□ 46% · 2d   Ctx □□□□□ 9% · 93K/1M
GM  5h □□□□□ 1% · 5h    7d ■■■■□ 84% · 13h  Ctx ■□□□□ 12% · 125K/1M
CX  5h ■■□□□ 42% · 1h   7d ■□□□□ 21% · 2d   Ctx ■□□□□ 25% · 50K/200K
```

- `5h` / `7d`: share of the 5-hour and weekly limit used, and the time until it resets
- `Ctx`: context in use. `CL` is this session; `GM` is your newest Antigravity conversation
- At 80% a figure turns to the warning color, and a toast says so once per limit window
- `12m old`: the last Gemini check failed, and these are the numbers from 12 minutes ago
- A narrow prompt drops the details first, then the bars. The desktop app draws smooth bars

GM is hidden without `agy`. CX checks recent session logs in `~/.codex/sessions` or `$CODEX_HOME/sessions` at startup, every minute and on `/usage-refresh`. The row is hidden without readable usage data. Limits reflect the last recorded snapshot and Ctx uses the last response’s total tokens. Codex data stays local.

## Install

In a terminal session of Claude Code:

```
/plugin install usage-band --marketplace 9changwan-sudo/usage-band
```

From a shell:

```
claude plugin install usage-band --marketplace 9changwan-sudo/usage-band
```

In the desktop app: + next to the prompt box > Plugins > Add marketplace, enter
`9changwan-sudo/usage-band`, then Add plugin.

## Use

The rows update by themselves: Claude's with each response and every 5 minutes while a session is open
(so use in the phone app or claude.ai shows up), Gemini's every 5 minutes. With `gbridgeUrl` set, an
unchanged value is sent again every 5 minutes so the phone can tell it is current.
`/usage-refresh` updates both now. Open sessions share one Gemini check.

## Settings (optional)

`geminiContextWindow`: the size in tokens that `GM` `Ctx` is measured against (default 1048576).
It is in Claude Code's `/config`.

`gbridgeUrl`, `gbridgeKey`: send the Claude and Gemini limits to a G-Bridge `usage-ingest` function, for a
phone dashboard. `gbridgeUrl` is `https://<project-ref>.supabase.co/functions/v1/usage-ingest`;
empty (the default) sends nothing. `gbridgeKey` is that function's `USAGE_INGEST_KEY`; Claude Code
keeps it in secure storage. Set both without putting the key on a command line:
`claude plugin configure usage-band@<marketplace> --values-stdin`, then type
`{"gbridgeUrl":"...","gbridgeKey":"..."}` and end the input (Ctrl+Z, Enter on Windows).
A value is sent only when it changes (whole percent or reset time), at most once a minute.
A failed send leaves the rows as they are and shows one toast.

## What it reads and runs

- Runs `agy -p /usage`, Antigravity's own usage report. It calls no model and uses no quota.
- Reads the last 1 MiB of your newest Antigravity transcript under
  `~/.gemini/antigravity-cli/brain`, and keeps only its token count.
- Keeps the last Gemini report (percentages and times) in Claude Code's storage for mods.
- Sends nothing unless you set `gbridgeUrl`. Then it sends only the Claude and Gemini limit
  numbers (percent used and reset time of each window) to that address. No tokens, no conversation.

## Limits

- Used on Windows. The macOS and Linux paths are covered by tests only.
- `agy` does not report its context window, so `GM` `Ctx` is only as right as the setting above.
- Not made or endorsed by Anthropic or Google.

## Test

```
claude plugin test .
```

## License

[MIT](LICENSE)

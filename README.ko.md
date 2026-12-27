# usage-band

[English](README.md)

Claude Code 입력창 위에 Claude, Gemini(Antigravity CLI), Codex 사용량을 표시합니다.

![입력창 위의 2줄: Claude와 Gemini의 5시간·일주일 한도와 컨텍스트](assets/screenshot.png)

터미널에서는 이렇게 보입니다.

```
CL  5h ■□□□□ 23% · 2h   7d ■■□□□ 46% · 2d   Ctx □□□□□ 9% · 93K/1M
GM  5h □□□□□ 1% · 5h    7d ■■■■□ 84% · 13h  Ctx ■□□□□ 12% · 125K/1M
CX  5h ■■□□□ 42% · 1h   7d ■□□□□ 21% · 2d   Ctx ■□□□□ 25% · 50K/200K
```

- `5h` / `7d`: 5시간 한도와 일주일 한도의 사용한 비율, 초기화까지 남은 시간
- `Ctx`: 사용 중인 컨텍스트. `CL`은 현재 세션, `GM`은 가장 최근 Antigravity 대화
- 80%부터 숫자가 경고색으로 바뀌고, 한도 기간마다 한 번 알림이 뜹니다
- `12m old`: 마지막 Gemini 조회에 실패해 12분 전 값을 보여주는 중
- 창이 좁으면 세부 정보, 막대 순서로 숨깁니다. 데스크톱 앱에서는 막대가 매끄럽게 그려집니다

`agy`가 없으면 GM 행을 숨깁니다. CX는 시작할 때, 매분, `/usage-refresh` 실행 시 `~/.codex/sessions` 또는 `$CODEX_HOME/sessions`의 최근 세션 기록을 확인합니다. 읽을 수 있는 사용량이 없으면 CX 행을 숨깁니다. 한도는 마지막 기록 기준이며 Ctx는 마지막 응답의 전체 토큰 수입니다. Codex 정보는 G-Bridge로 보내지 않습니다.

## 설치

Claude Code 터미널 세션에서:

```
/plugin install usage-band --marketplace 9changwan-sudo/usage-band
```

셸에서:

```
claude plugin install usage-band --marketplace 9changwan-sudo/usage-band
```

데스크톱 앱에서는 입력창 옆 + > Plugins > Add marketplace에 `9changwan-sudo/usage-band`를 넣고
Add plugin을 누릅니다.

## 사용

Claude 값은 응답이 올 때마다, 그리고 세션이 열려 있는 동안 5분마다 갱신됩니다(폰 앱·claude.ai에서 쓴 양도
반영). Gemini 값은 5분마다 갱신됩니다. `gbridgeUrl`을 설정하면 값이 그대로여도 5분마다 다시 보내서,
폰에서 최신 값인지 알 수 있습니다.
`/usage-refresh`를 입력하면 바로 갱신합니다. 열려 있는 세션끼리는 Gemini 조회 결과를 함께 씁니다.

## 설정 (선택)

`geminiContextWindow`: `GM`의 `Ctx`를 계산할 기준 토큰 수(기본값 1048576).
Claude Code의 `/config`에 있습니다.

`gbridgeUrl`, `gbridgeKey`: Claude·Gemini 한도를 G-Bridge `usage-ingest` 함수로 보내 휴대폰 대시보드에
보입니다. `gbridgeUrl`은 `https://<project-ref>.supabase.co/functions/v1/usage-ingest`입니다.
비어 있으면(기본값) 보내지 않습니다. `gbridgeKey`는 그 함수의 `USAGE_INGEST_KEY`이고,
Claude Code가 보안 저장소에 둡니다. 키를 명령줄에 두지 않고 넣는 방법:
`claude plugin configure usage-band@<marketplace> --values-stdin`을 실행하고
`{"gbridgeUrl":"...","gbridgeKey":"..."}`를 입력한 뒤 입력을 끝냅니다(Windows는 Ctrl+Z, Enter).
값이 바뀔 때만(정수 비율 또는 초기화 시각) 보내고, 1분에 1회까지만 보냅니다.
전송에 실패해도 입력창 위 표시는 그대로이고, 토스트를 1회 띄웁니다.

## 읽고 실행하는 것

- `agy -p /usage`(Antigravity의 사용량 조회)를 실행합니다. 모델을 부르지 않아 한도를 쓰지 않습니다.
- `~/.gemini/antigravity-cli/brain`에서 가장 최근 Antigravity 대화 기록의 마지막 1MiB를 읽고,
  토큰 수만 남깁니다.
- 마지막 Gemini 조회 결과(비율과 시각)를 Claude Code의 모드용 저장소에 보관합니다.
- `gbridgeUrl`을 설정하지 않으면 외부로 보내는 것은 없습니다. 설정하면 Claude·Gemini 한도 숫자
  (창마다 사용률과 초기화 시각)만 그 주소로 보냅니다. 토큰과 대화 내용은 보내지 않습니다.

## 한계

- Windows에서 사용했습니다. macOS와 Linux 경로는 테스트로만 확인했습니다.
- `agy`가 컨텍스트 크기를 알려주지 않아, `GM`의 `Ctx`는 위 설정값이 맞는 만큼만 정확합니다.
- Anthropic이나 Google이 만들거나 보증하는 도구가 아닙니다.

## 테스트

```
claude plugin test .
```

## 라이선스

[MIT](LICENSE)

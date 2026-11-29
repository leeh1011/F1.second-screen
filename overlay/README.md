# RaceIQ 오버레이 (데스크톱)

중계 화면 위 모서리에 RaceIQ 작은 창을 **반투명**으로 띄운다.
브라우저의 작은 창(Picture-in-Picture)은 배경을 투명하게 만들 수 없어서 Electron 으로 감쌌다.

```bash
cd overlay
npm install      # 처음 한 번 (Electron 내려받기, 수백 MB)
npm start
```

- 창 위쪽(LIVE · 경기 이름 줄)을 잡고 끌어서 옮긴다. 모서리를 끌어 크기를 바꾼다.
- 아래 슬라이더로 배경 불투명도를 바꾼다 (저장됨).
- `Cmd/Ctrl + Shift + M`: 마우스 클릭 통과 켜기/끄기 (켜면 창 뒤의 중계 화면을 그대로 조작)
- 배틀을 누르거나 "원래 화면"을 누르면 기본 브라우저에서 전체 화면이 열린다.
- 다른 주소로 띄우기: `RACEIQ_URL=http://localhost:3000 npm start`

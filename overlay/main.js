// RaceIQ 오버레이: 사이트의 작은 창(/live?view=mini)을 배경이 비치는 항상-위 창으로 띄운다.
// 브라우저 창은 배경을 투명하게 만들 수 없어서, 데스크톱 앱(Electron)으로 감싼다.
const { app, BrowserWindow, shell, screen, globalShortcut } = require("electron");

const SITE = process.env.RACEIQ_URL || "https://f1-second-screen.vercel.app";
const URL = `${SITE}/live?mode=live&view=mini&transparent=1`;

function createWindow() {
  const { width } = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: 360,
    height: 330,
    x: width - 380, // 오른쪽 위 모서리
    y: 40,
    transparent: true,      // 창 배경 투명 → 뒤의 중계 화면이 비친다
    frame: false,           // 제목 표시줄 없음 (머리 부분을 잡고 옮긴다)
    hasShadow: false,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    backgroundColor: "#00000000",
    webPreferences: { contextIsolation: true },
  });
  // 전체 화면 동영상 위에도 뜨도록
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadURL(URL);

  // "원래 화면" 등 새 창 열기는 기본 브라우저로
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  // 단축키: Cmd/Ctrl+Shift+M 으로 마우스 클릭 통과 켜기/끄기 (켜면 창 뒤의 중계를 바로 조작)
  let through = false;
  globalShortcut.register("CommandOrControl+Shift+M", () => {
    through = !through;
    win.setIgnoreMouseEvents(through, { forward: true });
  });
}

app.whenReady().then(createWindow);
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => app.quit());

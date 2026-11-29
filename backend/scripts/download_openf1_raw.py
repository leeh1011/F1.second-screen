"""OpenF1 과거 경기 원본 JSON 내려받기 (인증 불필요, 표준 라이브러리만 사용)

사용: backend 폴더에서
    python3 scripts/download_openf1_raw.py 11404
결과: data/openf1/raw/11404/{drivers,intervals,...}.json  (data/openf1 은 git 에 올라가지 않음)
실시간 파이프라인 테스트용으로, 학습 때와 같은 원본을 받아 둔다.
"""
import json
import sys
import time
from pathlib import Path
from urllib.request import urlopen

ENDPOINTS = ("drivers", "intervals", "position", "laps", "stints", "pit", "race_control", "overtakes")
key = int(sys.argv[1]) if len(sys.argv) > 1 else 11404
out = Path(__file__).resolve().parents[1] / "data" / "openf1" / "raw" / str(key)
out.mkdir(parents=True, exist_ok=True)
for name in ENDPOINTS:
    for attempt in range(4):
        try:
            with urlopen(f"https://api.openf1.org/v1/{name}?session_key={key}", timeout=120) as r:
                data = json.loads(r.read().decode("utf-8"))
            break
        except Exception as e:  # noqa: BLE001
            print(f"  {name}: 재시도 ({e})")
            time.sleep(5 * (attempt + 1))
    else:
        sys.exit(f"{name} 다운로드 실패")
    (out / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print(f"{name}: {len(data)}건")
    time.sleep(2.1)
print("완료:", out)

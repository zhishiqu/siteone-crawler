#!/usr/bin/env bash
# 按 URL 把网站克隆到统一的 clones/ 目录，并维护 clones/registry.json 索引。
# 用法: scripts/clone-url.sh <url> [--runtime-click=<selector>]... [--no-runtime-assets] [额外 crawler 参数...]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLONES_DIR="$ROOT/clones"
REGISTRY="$CLONES_DIR/registry.json"

if [ "$#" -lt 1 ]; then
  echo "用法: $0 <url> [--runtime-click=<selector>]... [--no-runtime-assets] [额外 crawler 参数...]" >&2
  exit 1
fi
URL="$1"
shift

# 脚本自有参数与转发给 crawler 的参数分开
CLICKS=()
CRAWLER_ARGS=()
RUNTIME_ASSETS=1
for arg in "$@"; do
  case "$arg" in
    --runtime-click=*) CLICKS+=("${arg#*=}") ;;
    --no-runtime-assets) RUNTIME_ASSETS=0 ;;
    *) CRAWLER_ARGS+=("$arg") ;;
  esac
done

# 选择 crawler 可执行文件：仓库构建产物优先，其次下载的官方二进制
CRAWLER=""
for candidate in "$ROOT/target/release/siteone-crawler" "$ROOT/tmp/bin/siteone-crawler/siteone-crawler"; do
  if [ -x "$candidate" ]; then
    CRAWLER="$candidate"
    break
  fi
done
if [ -z "$CRAWLER" ]; then
  CRAWLER="$(command -v siteone-crawler || true)"
fi
if [ -z "$CRAWLER" ]; then
  echo "未找到 siteone-crawler，请先执行 cargo build --release" >&2
  exit 1
fi

# 由 URL 解析出主机与路径，作为目录层级（冒号等字符换成下划线）
HOST="$(node -e 'process.stdout.write(new URL(process.argv[1]).host.replace(/[:]/g, "_"))' "$URL")"
URL_PATH="$(node -e 'const p=new URL(process.argv[1]).pathname.replace(/^\/+|\/+$/g,""); process.stdout.write(p)' "$URL")"
TASK_DIR="$CLONES_DIR/$HOST/${URL_PATH:-_root}"
SITE_DIR="$TASK_DIR/site"

mkdir -p "$SITE_DIR"

echo "→ 克隆 $URL"
echo "  目录: ${SITE_DIR#"$ROOT"/}"

"$CRAWLER" \
  --url="$URL" \
  --single-page \
  --offline-export-dir="$SITE_DIR" \
  --offline-export-preserve-url-structure \
  --no-color \
  ${CRAWLER_ARGS[@]+"${CRAWLER_ARGS[@]}"} 2>&1 | tee "$TASK_DIR/clone.log"

# 优先把 index.html 作为入口，其次取第一个 HTML（用 sed 而不是 head，避免 pipefail 下的 SIGPIPE）
ENTRY="$(cd "$SITE_DIR" && find . -type f -name index.html | sort | sed -n 1p)"
if [ -z "$ENTRY" ]; then
  ENTRY="$(cd "$SITE_DIR" && find . -type f -name '*.html' | sort | sed -n 1p)"
fi
if [ -z "$ENTRY" ]; then
  echo "离线导出未生成 HTML，克隆失败" >&2
  exit 1
fi
ENTRY="${ENTRY#./}"

# 静态抓取发现不了运行时才请求的资源，用无头浏览器补齐
if [ "$RUNTIME_ASSETS" -eq 1 ]; then
  echo "→ 补充运行时资源"
  RUNTIME_ARGS=()
  for click in ${CLICKS[@]+"${CLICKS[@]}"}; do
    RUNTIME_ARGS+=(--click "$click")
  done
  if ! node "$ROOT/scripts/capture-runtime-assets.mjs" "$URL" "$SITE_DIR" ${RUNTIME_ARGS[@]+"${RUNTIME_ARGS[@]}"} 2>&1 | tee -a "$TASK_DIR/clone.log"; then
    echo "⚠ 运行时资源补充失败，仅保留静态克隆" >&2
  fi
fi

TITLE="$(node -e '
const fs = require("fs");
const html = fs.readFileSync(process.argv[1], "utf8");
const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
process.stdout.write(m ? m[1].replace(/\s+/g, " ").trim() : "");
' "$SITE_DIR/$ENTRY")"

# --version 以退出码 2 结束，这里忽略其退出状态
VERSION="$("$CRAWLER" --version 2>&1 | sed -E 's/.*Version: *([0-9.]+).*/\1/' | head -n 1 || true)"

node - "$REGISTRY" "$URL" "${TASK_DIR#"$ROOT"/}" "$ENTRY" "$TITLE" "$VERSION" <<'JS'
const fs = require("fs");
const [file, url, dir, entry, title, version] = process.argv.slice(2);

let registry = { version: 1, clones: [] };
if (fs.existsSync(file)) {
  registry = JSON.parse(fs.readFileSync(file, "utf8"));
}
const now = new Date().toISOString();
const record = {
  url,
  dir,
  entry: `${dir}/site/${entry}`,
  title,
  clonedAt: now,
  crawler: version,
};

// 同一个 URL 重复克隆时覆盖旧记录
const clones = (registry.clones || []).filter((c) => c.url !== url);
clones.push(record);
clones.sort((a, b) => a.url.localeCompare(b.url));

fs.writeFileSync(
  file,
  JSON.stringify({ version: 1, updatedAt: now, clones }, null, 2) + "\n"
);
JS

echo "✓ 完成: ${TASK_DIR#"$ROOT"/}/site/$ENTRY"
echo "  预览: $CRAWLER --serve-offline=$SITE_DIR"

#!/bin/sh
script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd) || exit 1
if ! "$script_dir/node" -e "process.exit(process.versions.node === '@NODE_VERSION@' ? 0 : 1)" >/dev/null 2>&1; then
  echo '打不开：下载的版本和这台 Mac 的芯片对不上，或者没解压完整。' >&2
  echo '在苹果菜单「关于本机」看芯片：Apple 芯片下载 mac-arm64，Intel 下载 mac-x64。解压后再双击「启动」。' >&2
  exit 1
fi
exec "$script_dir/node" "$script_dir/packaging/portable.ts"

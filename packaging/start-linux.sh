#!/bin/sh
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
if ! "$script_dir/node" -e "process.exit(process.versions.node === '@NODE_VERSION@' ? 0 : 1)" >/dev/null 2>&1; then
  echo '打不开：需要 64 位 Linux（x64）。是的话，把整个压缩包重新解压一遍，确认 node 和 启动.sh 有运行权限。' >&2
  exit 1
fi
exec "$script_dir/node" "$script_dir/packaging/portable.ts"

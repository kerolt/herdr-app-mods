#!/usr/bin/env python3
"""把本仓库里的 mod 源码同步到 Herdr 的 mods 运行目录。"""

import argparse
import json
import os
from fnmatch import fnmatch
from pathlib import Path
import shutil
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent
GROUPS = ("mods/personal", "mods/enhanced")
# 与 Herdr 运行时自动写入或缓存的文件分离：它们属于运行目录，不进入源码仓库，同步时也不删除。
EXCLUDE = (".*", "*.d.ts", "jsconfig.json", "node_modules", "__pycache__")


def default_home():
    return Path(os.environ.get("HERDR_APP_HOME") or "~/.config/herdr-app").expanduser()


def included(name):
    return not any(fnmatch(name, pattern) for pattern in EXCLUDE)


def reserved_names(home):
    """Herdr 官方 mod 的目录名：启动时比对哈希并覆盖，不能占用。"""
    record = home / "installed.json"
    if not record.is_file():
        return set()
    installed = json.loads(record.read_text(encoding="utf-8"))
    return {key for key in installed if not key.startswith("layout:")}


def sources(only, home):
    found = {}
    for group in GROUPS:
        base = ROOT / group
        if not base.is_dir():
            continue
        for entry in sorted(base.iterdir()):
            if not entry.is_dir() or entry.name.startswith("."):
                continue
            has_mod = any((entry / name).is_file() for name in ("main.js", "link.js", "mod.json"))
            if not has_mod:
                continue
            if only and entry.name not in only:
                continue
            if entry.name in found:
                raise ValueError(f"{entry.name} 出现在多个分组中：{found[entry.name]} 与 {entry}")
            found[entry.name] = entry

    missing = sorted(set(only) - set(found))
    if missing:
        raise ValueError(f"找不到 mod：{', '.join(missing)}")

    clash = sorted(set(found) & reserved_names(home))
    if clash:
        raise ValueError(f"运行名与 Herdr 官方 mod 重名：{', '.join(clash)}，请换一个目录名。")
    return found


def mirror(source, dest, dry_run=False):
    """按内容比对同步一个目录，返回变更清单。"""
    changes = []
    wanted = set()

    for folder, dirs, names in os.walk(source):
        dirs[:] = sorted(name for name in dirs if included(name))
        rel = Path(folder).relative_to(source)
        for name in dirs:
            wanted.add(rel / name)
            if not (dest / rel / name).is_dir():
                changes.append(f"mkdir      {(rel / name).as_posix()}/")
                if not dry_run:
                    (dest / rel / name).mkdir(parents=True, exist_ok=True)
        for name in sorted(filter(included, names)):
            wanted.add(rel / name)
            src, dst = Path(folder, name), dest / rel / name
            if dst.is_file() and not dst.is_symlink() and dst.read_bytes() == src.read_bytes():
                continue
            changes.append(f"write      {(rel / name).as_posix()}")
            if dry_run:
                continue
            if dst.is_dir() and not dst.is_symlink():
                shutil.rmtree(dst)
            # 整文件替换：Herdr 一检测到文件变化就重载 mod，避免读到写了一半的文件。
            stage = dst.with_name(f".sync-{name}")
            shutil.copy2(src, stage)
            os.replace(stage, dst)

    if dest.is_dir():
        for folder, dirs, names in os.walk(dest, topdown=False):
            rel = Path(folder).relative_to(dest)
            if any(not included(part) for part in rel.parts):
                continue
            for name in [*names, *dirs]:
                if not included(name) or (rel / name) in wanted:
                    continue
                changes.append(f"delete     {(rel / name).as_posix()}")
                if not dry_run:
                    target = dest / rel / name
                    if target.is_dir() and not target.is_symlink():
                        shutil.rmtree(target)
                    else:
                        target.unlink()
    return changes


def sync_one(name, source, home, dry_run=False):
    runtime = home / "mods"
    dest = runtime / name
    if runtime.is_symlink():
        raise ValueError(f"mods 目录不能是符号链接：{runtime}")
    if dest.is_symlink() or (dest.exists() and not dest.is_dir()):
        raise ValueError(f"运行目录必须为普通目录：{dest}")
    if dry_run:
        return mirror(source, dest, dry_run=True)
    runtime.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        return mirror(source, dest)
    # 新 mod 先在临时目录写完，再整体改名，Herdr 不会读到半成品。
    with tempfile.TemporaryDirectory(prefix=".sync-", dir=runtime) as stage:
        folder = Path(stage) / name
        folder.mkdir()
        mirror(source, folder)
        folder.rename(dest)
    return [f"create     mods/{name}/"]


def snapshot(mods):
    files = {}
    for source in mods.values():
        for folder, dirs, names in os.walk(source):
            dirs[:] = [name for name in dirs if included(name)]
            for file in filter(included, names):
                path = Path(folder, file)
                try:
                    stat = path.stat()
                except FileNotFoundError:
                    # 编辑器替换文件时可能短暂消失，下一轮快照会看到最终文件。
                    continue
                files[path] = (stat.st_ino, stat.st_size, stat.st_mtime_ns)
    return files


def watch(mods, home):
    print(f"监视 {len(mods)} 个 mod 的源码变化，Ctrl+C 结束。", flush=True)
    previous = snapshot(mods)
    while True:
        time.sleep(0.4)
        current = snapshot(mods)
        if current == previous:
            continue
        previous = current
        for name, source in mods.items():
            changes = sync_one(name, source, home)
            if changes:
                print(f"Synced {name}（{len(changes)} 项变更）", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("only", nargs="*", metavar="MOD", help="只同步指定名称的 mod")
    parser.add_argument("--home", type=Path, default=default_home(),
                        help="Herdr 配置目录（默认 $HERDR_APP_HOME 或 ~/.config/herdr-app）")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="只检查差异，不写入文件")
    mode.add_argument("--watch", action="store_true", help="监视源码变化并自动同步")
    args = parser.parse_args()

    home = args.home.expanduser().resolve()
    mods = sources(set(args.only), home)

    if args.watch:
        watch(mods, home)
        return

    stale = False
    for name, source in sorted(mods.items()):
        changes = sync_one(name, source, home, dry_run=args.check)
        if args.check:
            if changes:
                stale = True
                print(f"{name} 与源码不一致：", file=sys.stderr)
                for line in changes:
                    print(f"  {line}", file=sys.stderr)
        else:
            for line in changes:
                print(f"{name}: {line}")

    if args.check:
        if stale:
            raise SystemExit("存在差异，运行 python3 sync.py 同步。")
        print(f"已同步：{len(mods)} 个 mod 与源码一致。")


if __name__ == "__main__":
    main()

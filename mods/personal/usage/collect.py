#!/usr/bin/env python3
"""汇总一台机器上的全部 token 用量：magpie 网关、直连 codex、agy 会话日志。

输出 JSON：{"period", "since", "total", "agents"}，agents 里每个 agent 带对应 models。
"""
import datetime
import glob
import json
import os
import subprocess
import sys
import urllib.parse
import urllib.request


def num(value):
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def money(value):
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def parse_ts(text):
    if not text:
        return None
    try:
        return datetime.datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return None


def empty_usage():
    return {
        "calls": 0, "input": 0, "output": 0,
        "cache_read": 0, "cache_write": 0, "reasoning": 0,
        "cost": 0.0,
    }


def add_usage(target, source):
    for key in ("calls", "input", "output", "cache_read", "cache_write", "reasoning"):
        target[key] += num(source.get(key))
    target["cost"] += money(source.get("cost"))


def usage_of(source):
    out = empty_usage()
    add_usage(out, source or {})
    return out


def models_of(source):
    rows = []
    for item in source or []:
        if not isinstance(item, dict) or not item.get("id"):
            continue
        row = usage_of(item)
        row["id"] = str(item["id"])
        rows.append(row)
    return rows


def fetch_json(url):
    with urllib.request.urlopen(url, timeout=10) as resp:
        return json.load(resp)


def gateway_url():
    path = os.path.expanduser("~/.config/magpie/gateway.json")
    if not os.path.isfile(path):
        raise RuntimeError("magpie 未运行（找不到 gateway.json）")
    try:
        with open(path, encoding="utf-8") as handle:
            info = json.load(handle)
    except Exception as error:
        raise RuntimeError(f"gateway.json 无法解析：{error}")
    addr = info.get("addr") if isinstance(info, dict) else None
    if not addr:
        raise RuntimeError("gateway.json 缺少 addr")
    return f"http://{addr}"


def magpie_error(data):
    raw = data.get("error")
    if not raw:
        return None
    if isinstance(raw, dict):
        return raw.get("message") or raw.get("code") or "magpie 错误"
    return str(raw)


def collect_magpie(period):
    base_url = gateway_url()
    try:
        base = fetch_json(f"{base_url}/v1/magpie/usage?period={urllib.parse.quote(period)}")
    except Exception as error:
        raise RuntimeError(f"magpie 请求失败：{error}")
    message = magpie_error(base)
    if message:
        raise RuntimeError(message)

    total = usage_of(base)
    agents = {}
    for item in base.get("agents") or []:
        agent_id = item.get("id")
        if not agent_id:
            continue
        if num(item.get("calls")) == 0 and num(item.get("input")) + num(item.get("output")) == 0:
            continue
        row = usage_of(item)
        row["id"] = str(agent_id)
        row["models"] = []
        try:
            query = urllib.parse.urlencode({"period": period, "agent": agent_id})
            detail = fetch_json(f"{base_url}/v1/magpie/usage?{query}")
            if not magpie_error(detail):
                row = usage_of(detail)
                row["id"] = str(agent_id)
                row["models"] = models_of(detail.get("models"))
        except Exception:
            pass
        agents[row["id"]] = row
    return base, total, agents


def session_provider(first_line):
    try:
        meta = json.loads(first_line)
    except Exception:
        return None
    if meta.get("type") != "session_meta":
        return None
    payload = meta.get("payload") or {}
    return payload.get("model_provider")


def codex_lines(path):
    if path.endswith(".zst"):
        try:
            proc = subprocess.Popen(
                ["zstd", "-dc", path],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, errors="replace",
            )
        except OSError:
            return
        with proc.stdout:
            for line in proc.stdout:
                yield line
        proc.wait()
        return
    with open(path, encoding="utf-8", errors="replace") as handle:
        for line in handle:
            yield line


def add_codex_event(bucket, model, ts, since, usage):
    if not ts or ts < since:
        return
    raw_in = num(usage.get("input_tokens"))
    cached = num(usage.get("cached_input_tokens"))
    cache_write = num(usage.get("cache_write_input_tokens"))
    row = bucket.get(model)
    if row is None:
        row = empty_usage()
        bucket[model] = row
    row["calls"] += 1
    row["input"] += max(0, raw_in - cached - cache_write)
    row["output"] += num(usage.get("output_tokens"))
    row["cache_read"] += cached
    row["cache_write"] += cache_write
    row["reasoning"] += num(usage.get("reasoning_output_tokens"))


def collect_codex(since):
    roots = [
        os.path.expanduser("~/.codex/sessions"),
        os.path.expanduser("~/.codex/archived_sessions"),
    ]
    since_ts = since.timestamp()
    models = {}
    for root in roots:
        if not os.path.isdir(root):
            continue
        for folder, _dirs, names in os.walk(root):
            for name in names:
                if not (name.endswith(".jsonl") or name.endswith(".jsonl.zst")):
                    continue
                path = os.path.join(folder, name)
                try:
                    if os.stat(path).st_mtime < since_ts:
                        continue
                except OSError:
                    continue
                lines = codex_lines(path)
                try:
                    first = next(lines, None)
                except Exception:
                    continue
                if not first:
                    continue
                provider = session_provider(first)
                # 走 magpie 的 codex 会话已由 magpie 统计，只补直连的 openai 会话。
                if provider not in (None, "", "openai"):
                    continue
                latest_model = None
                record_rows = {}
                count_rows = {}
                prev_totals = None
                had_record = False
                for line in lines:
                    try:
                        event = json.loads(line)
                    except Exception:
                        continue
                    kind = event.get("type")
                    ts = parse_ts(event.get("timestamp"))
                    payload = event.get("payload") or {}
                    if kind == "turn_context":
                        model = payload.get("model")
                        if model:
                            latest_model = str(model)
                        continue
                    if kind == "token_usage_record":
                        usage = payload.get("usage") or {}
                        model = payload.get("model") or latest_model or "unknown"
                        add_codex_event(record_rows, str(model), ts, since, usage)
                        had_record = True
                    elif kind == "event_msg" and payload.get("type") == "token_count":
                        info = payload.get("info") or {}
                        totals = info.get("total_token_usage")
                        if not isinstance(totals, dict):
                            continue
                        keys = (
                            "input_tokens", "cached_input_tokens", "cache_write_input_tokens",
                            "output_tokens", "reasoning_output_tokens",
                        )
                        current = {key: num(totals.get(key)) for key in keys}
                        if prev_totals and any(current[key] < prev_totals[key] for key in keys):
                            delta = dict(current)
                        elif prev_totals:
                            delta = {key: current[key] - prev_totals[key] for key in keys}
                        else:
                            delta = dict(current)
                        prev_totals = current
                        if sum(delta.values()) <= 0 or not ts or ts < since:
                            continue
                        usage = {
                            "input_tokens": delta["input_tokens"],
                            "cached_input_tokens": delta["cached_input_tokens"],
                            "cache_write_input_tokens": delta["cache_write_input_tokens"],
                            "output_tokens": delta["output_tokens"],
                            "reasoning_output_tokens": delta["reasoning_output_tokens"],
                        }
                        add_codex_event(count_rows, latest_model or "unknown", ts, since, usage)
                chosen = record_rows if had_record else count_rows
                for model, row in chosen.items():
                    key = model if "/" in model else f"codex/{model}"
                    target = models.get(key)
                    if target is None:
                        target = empty_usage()
                        models[key] = target
                    add_usage(target, row)
    return models


def collect_agy(since):
    since_ts = since.timestamp()
    models = {}
    seen_conversations = set()
    pattern = os.path.expanduser("~/.gemini/antigravity*/brain/*/.system_generated/logs/transcript.jsonl")
    for path in sorted(glob.glob(pattern)):
        parts = path.split(os.sep)
        try:
            index = parts.index("brain")
            conversation = parts[index + 1]
        except (ValueError, IndexError):
            conversation = path
        if conversation in seen_conversations:
            continue
        try:
            if os.stat(path).st_mtime < since_ts:
                continue
        except OSError:
            continue
        seen_conversations.add(conversation)
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if "_tokens" not in line:
                    continue
                try:
                    event = json.loads(line)
                except Exception:
                    continue
                if event.get("type") != "PLANNER_RESPONSE":
                    continue
                if "input_tokens" not in event and "output_tokens" not in event:
                    continue
                ts = parse_ts(event.get("created_at"))
                if not ts or ts < since:
                    continue
                model = str(event.get("model") or "unknown")
                row = models.get(model)
                if row is None:
                    row = empty_usage()
                    models[model] = row
                row["calls"] += 1
                row["input"] += num(event.get("input_tokens"))
                row["output"] += num(event.get("output_tokens"))
                row["cache_read"] += num(event.get("cache_read_tokens"))
                row["cache_write"] += num(event.get("cache_write_tokens"))
                row["reasoning"] += num(event.get("thinking_tokens")) + num(event.get("reasoning_tokens"))
    return models


def merge_agent(agents, agent_id, models):
    if not models:
        return
    row = agents.get(agent_id)
    if row is None:
        row = empty_usage()
        row["id"] = agent_id
        row["models"] = []
        agents[agent_id] = row
    existing = {model["id"]: model for model in row.get("models") or []}
    for model_id, usage in models.items():
        target = existing.get(model_id)
        if target is None:
            target = dict(usage)
            target["id"] = model_id
            existing[model_id] = target
            row["models"].append(target)
        else:
            add_usage(target, usage)
        add_usage(row, usage)


def main():
    period = sys.argv[1] if len(sys.argv) > 1 else "today"
    base, total, agents = collect_magpie(period)
    since = parse_ts(base.get("since"))
    if since is None:
        now = datetime.datetime.now().astimezone()
        midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
        days = {"today": 0, "7d": 6, "30d": 29}.get(period, 0)
        since = midnight - datetime.timedelta(days=days)

    codex = collect_codex(since)
    merge_agent(agents, "codex", codex)
    for row in codex.values():
        add_usage(total, row)

    agy = collect_agy(since)
    merge_agent(agents, "agy", agy)
    for row in agy.values():
        add_usage(total, row)

    result = {
        "period": period,
        "since": since.isoformat(),
        "total": total,
        "agents": list(agents.values()),
    }
    json.dump(result, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(str(error) or error.__class__.__name__, file=sys.stderr)
        sys.exit(1)

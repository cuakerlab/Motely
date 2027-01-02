#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Motely frpc 一键修复脚本
  1) 自动定位 frpc 进程 / 配置文件（兼容路径含空格，如 "Application Support"）
  2) 备份配置，写入 transport.tcpMux=false + 放宽心跳（TOML / INI 两种格式都支持）
  3) 用 frpc verify 校验，失败自动回滚
  4) 重启 frpc（launchd / brew services / 手工启动三种方式自动识别）
  5) 清理上次误创建的垃圾文件，并做端到端连通性自检
"""

import glob
import os
import plistlib
import re
import shutil
import subprocess
import sys
import time

HOME = os.environ.get("HOME") or os.path.expanduser("~")
SELF = "Motely-frpc-fix"


def say(msg):
    print(msg, flush=True)


def _exec(cmd, timeout=25):
    """执行命令，输出写入临时文件；超时时连同整个进程组一起杀掉，避免管道被子进程占住而永久挂起。"""
    import tempfile
    outf = tempfile.TemporaryFile()
    rc = -1
    try:
        p = subprocess.Popen(cmd, shell=True, stdout=outf, stderr=subprocess.STDOUT,
                             stdin=subprocess.DEVNULL, start_new_session=True)
        try:
            rc = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(os.getpgid(p.pid), 9)
            except Exception:
                try:
                    p.kill()
                except Exception:
                    pass
            try:
                p.wait(timeout=5)
            except Exception:
                pass
            rc = -1
    except Exception:
        rc = -1
    finally:
        try:
            outf.seek(0)
            data = outf.read().decode("utf-8", "replace")
        except Exception:
            data = ""
        try:
            outf.close()
        except Exception:
            pass
    return rc, data.strip()


def sh(cmd, timeout=25):
    return _exec(cmd, timeout)[1]


def run(cmd, timeout=25):
    rc, data = _exec(cmd, timeout)
    return rc, data


# ───────────────────────── 1. 找 frpc 进程与可执行文件 ─────────────────────────

def _real_binary(pid):
    """用 lsof 取进程真正加载的可执行文件路径（能正确保留空格）。"""
    out = sh("lsof -p %s -a -d txt 2>/dev/null" % pid)
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 9 and parts[8].startswith("/"):
            p = parts[8]
            if "frpc" in os.path.basename(p).lower():
                return p
            if os.path.basename(p).lower() in ("bash", "sh", "zsh"):
                return None  # 脚本启动：真正可执行文件在脚本里
    return None


def frpc_processes():
    """轻量：返回 [(pid, 完整命令行)]，只做 ps，不调用 lsof（lsof 较慢）"""
    out = sh("ps -A -o pid=,command=")
    me = os.getpid()
    parent = os.getppid()
    self_markers = [os.path.abspath(sys.argv[0]) if sys.argv and sys.argv[0] else "",
                    "motely_frpc_fix"]
    found = []
    for line in out.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) != 2:
            continue
        pid, cmd = parts[0], parts[1]
        try:
            if int(pid) in (me, parent):
                continue
        except ValueError:
            continue
        low = cmd.lower()
        if any(m and m.lower() in low for m in self_markers):
            continue
        if not re.search(r'(^|[\s/])frpc(\s|$)', low):
            continue
        found.append((pid, cmd))
    return found


def join_path(tokens, start, limit=8):
    """从 tokens[start] 开始贪心拼接，直到得到一个真实存在的文件（解决路径含空格）。"""
    for k in range(start, min(start + limit, len(tokens))):
        p = " ".join(tokens[start:k + 1])
        if os.path.isfile(p):
            return p
    return None


def config_from_argv(cmd, binary):
    """从 ps 命令行里还原 '-c <配置路径>'，路径含空格也能正确还原。"""
    if not cmd:
        return None
    rest = cmd
    if binary and rest.startswith(binary):
        rest = rest[len(binary):].strip()
    tokens = rest.split()
    for i, t in enumerate(tokens):
        if t in ("-c", "--config") and i + 1 < len(tokens):
            p = join_path(tokens, i + 1)
            if p:
                return p
    # 兜底：命令行里任何以 .toml/.ini 结尾的片段
    for i, t in enumerate(tokens):
        if t.endswith((".toml", ".ini")):
            p = join_path(tokens, i)
            if p:
                return p
    return None


# ───────────────────────── 2. 找配置文件 ─────────────────────────

SEARCH_ROOTS = [
    os.path.join(HOME, "Library", "Application Support"),
    os.path.join(HOME, ".config"),
    os.path.join(HOME, "motely"),
    os.path.join(HOME, "frp"),
    "/opt/motely-frp",
    "/usr/local/etc/frp",
    "/opt/homebrew/etc/frp",
    "/etc/frp",
    "/etc/motely-frp",
]
SKIP_DIRS = {"Caches", ".Trash", "node_modules", ".git", "Downloads", "Movies", "Music",
             "Pictures", "Application Support/Adobe", ".cache", "node_modules", ".npm",
             "DerivedData", ".Trashes", "Containers", "Group Containers", ".docker"}
# 扫描时允许的浅层目录名（相对 HOME）
ALLOW_SHALLOW = {"Library", "Application Support", ".config", "motely", "frp"}
MAX_DEPTH = 4
SCAN_BUDGET = 20.0


def looks_like_frpc_config(path):
    try:
        txt = open(path, encoding="utf-8", errors="replace").read()
    except Exception:
        return False
    low = txt.lower()
    has_addr = ("serveraddr" in low) or ("server_addr" in low)
    has_proxy = ("proxies" in low) or ("motely-http" in low)
    return has_addr and has_proxy


def looks_like_frpc_config_soft(path):
    """宽松判定：只要像 frpc 配置就算（命令行来源优先采纳）"""
    try:
        txt = open(path, encoding="utf-8", errors="replace").read()
    except Exception:
        return False
    low = txt.lower()
    return ("serveraddr" in low) or ("server_addr" in low) or ("motely-http" in low)


def score_config(path):
    try:
        txt = open(path, encoding="utf-8", errors="replace").read().lower()
    except Exception:
        return -1
    s = 0
    if "motely-http" in txt:
        s += 5
    if "serveraddr" in txt or "server_addr" in txt:
        s += 3
    if "proxies" in txt:
        s += 2
    if "auth.token" in txt or "auth_token" in txt:
        s += 1
    return s


def launchd_plists():
    """返回 [(plist路径, label, ProgramArguments)]"""
    res = []
    for d in (os.path.join(HOME, "Library", "LaunchAgents"),
              "/Library/LaunchAgents", "/Library/LaunchDaemons"):
        for p in glob.glob(os.path.join(d, "*.plist")):
            try:
                with open(p, "rb") as f:
                    pl = plistlib.load(f)
            except Exception:
                continue
            args = pl.get("ProgramArguments") or []
            blob = " ".join(args) + " " + str(pl.get("Program") or "")
            if "frpc" not in blob.lower():
                continue
            res.append((p, os.path.splitext(os.path.basename(p))[0], args))
    return res


def bounded_walk(root, max_depth=MAX_DEPTH, budget=SCAN_BUDGET, want_names=None, want_prefixes=None, want_all=False):
    """有限深度 + 时间预算的文件查找，避免在大 home 目录上卡死。"""
    found = []
    root = os.path.abspath(os.path.expanduser(root))
    if not os.path.isdir(root):
        return found
    t0 = time.time()
    base_depth = root.rstrip(os.sep).count(os.sep)
    for dirpath, dirnames, filenames in os.walk(root, topdown=True):
        if time.time() - t0 > budget:
            break
        depth = dirpath.rstrip(os.sep).count(os.sep) - base_depth
        if depth >= max_depth:
            dirnames[:] = []
            continue
        keep = []
        for d in dirnames:
            if d in SKIP_DIRS:
                continue
            if d.startswith(".") and d not in ALLOW_SHALLOW:
                continue
            keep.append(d)
        if os.path.basename(dirpath) == "Library":
            keep = [d for d in keep if d == "Application Support"]
        dirnames[:] = keep
        for fn in filenames:
            if want_all:
                found.append(os.path.join(dirpath, fn))
            elif want_names and fn in want_names:
                found.append(os.path.join(dirpath, fn))
            elif want_prefixes and any(fn.startswith(p) for p in want_prefixes):
                found.append(os.path.join(dirpath, fn))
    return found


def discover_config(pids_and_bins):
    """分级发现：命令行 → launchd → 有限深度扫描。命中即返回，不再全盘扫描。"""

    # 阶段 1：运行中的 frpc 命令行（最快最准）
    for pid, cmd in pids_and_bins:
        c = config_from_argv(cmd, _real_binary(pid))
        if c and looks_like_frpc_config_soft(c):
            return (score_config(c), c, "argv"), [(c, "argv")]

    # 阶段 2：launchd plist
    for path, label, args in launchd_plists():
        for i, a in enumerate(args):
            if a in ("-c", "--config") and i + 1 < len(args):
                p = args[i + 1]
                if os.path.isfile(p) and looks_like_frpc_config_soft(p):
                    return (score_config(p), p, "launchd:" + label), [(p, "launchd")]

    # 阶段 3：有限深度扫描（全流程共享一个时间预算）
    cands = []
    deadline = time.time() + SCAN_BUDGET
    names = {"frpc.toml", "frpc.ini"}
    prefixes = ("frpc",)
    for root in SEARCH_ROOTS:
        left = deadline - time.time()
        if left <= 0:
            break
        for p in bounded_walk(root, budget=left, want_names=names, want_prefixes=prefixes):
            cands.append(("glob", p))
    # 阶段 3b：shell 脚本里出现的 -c 路径（仅限已扫描到的目录）
    for root in (os.path.join(HOME, "Library", "Application Support"), os.path.join(HOME, "motely")):
        left = deadline - time.time()
        if left <= 0:
            break
        for p in bounded_walk(root, max_depth=3, budget=left, want_all=True):
            if not p.endswith(".sh"):
                continue
            try:
                txt = open(p, encoding="utf-8", errors="replace").read()
            except Exception:
                continue
            if "frpc" not in txt:
                continue
            for m in re.finditer(r"-c\s+([^\s'\"]+\.(?:toml|ini))", txt):
                q = m.group(1)
                if os.path.isfile(q):
                    cands.append(("script:" + os.path.basename(p), q))

    # 去重 + 打分（同分时取最近修改的那份，避免多实例时改错文件）
    scored = {}
    for src, p in cands:
        if not os.path.isfile(p):
            continue
        s = score_config(p)
        if s < 0:
            continue
        if p not in scored or s > scored[p][0]:
            scored[p] = (s, src)
    if not scored:
        return None, cands
    best_s = max(v[0] for v in scored.values())
    top = [(p, v) for p, v in scored.items() if v[0] == best_s]
    try:
        top.sort(key=lambda kv: os.path.getmtime(kv[0]), reverse=True)
    except Exception:
        pass
    p, (s, src) = top[0]
    if len(top) > 1:
        say("    ! 发现多份同级候选配置，已选最近修改的：%s" % p)
        for q, _ in top[1:]:
            say("      其它候选: %s" % q)
    return (s, p, src), cands


def find_binary(config_path):
    """找一个可用的 frpc 可执行文件。"""
    cands = []
    for pid, cmd in frpc_processes():
        b = _real_binary(pid)
        if b:
            cands.append(b)
    dirs = [os.path.dirname(config_path)] if config_path else []
    dirs += ["/opt/motely-frp/bin", "/usr/local/bin", "/opt/homebrew/bin",
             os.path.join(HOME, "Library", "Application Support", "motely")]
    for d in dirs:
        if not d:
            continue
        cands += glob.glob(os.path.join(d, "frpc"))
        cands += glob.glob(os.path.join(d, "**", "frpc"), recursive=True)
    for c in cands:
        if c and os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    return None


# ───────────────────────── 3. 改配置 ─────────────────────────

DOTTED_RE = re.compile(r"^\s*transport\.(tcp_?mux|heartbeat_?interval|heartbeat_?timeout)\s*=", re.I)
BARE_RE = re.compile(r"^\s*(tcp_?mux|heartbeat_?interval|heartbeat_?timeout)\s*=", re.I)
# 既要匹配 [transport] 普通表，也要匹配 [[proxies]] 数组表 —— 两者都是「表的起点」
TABLE_RE = re.compile(r"^\s*\[\[?\s*([A-Za-z0-9_.\-]+)\s*\]\]?\s*$")


def patch_config(path, mux="false"):
    """返回 (新内容, 描述)。自动适配 TOML 点号 / TOML 表 / INI 三种写法。"""
    raw = open(path, encoding="utf-8").read()
    lines = raw.split("\n")

    sections = []          # [(行号, 表名)]
    for i, l in enumerate(lines):
        m = TABLE_RE.match(l)
        if m:
            sections.append((i, m.group(1).lower()))

    has_common = any(name == "common" for _, name in sections)
    has_transport_table = any(name == "transport" for _, name in sections)
    has_dotted_transport = any(DOTTED_RE.match(l) or re.match(r"^\s*transport\.[A-Za-z]", l) for l in lines)

    if has_common:
        style = "ini"
    elif has_transport_table:
        style = "toml-table"
    elif has_dotted_transport:
        style = "toml-dotted"
    else:
        style = "toml-new"

    # 1) 删掉旧的同类设置
    cleaned, cur = [], None
    for l in lines:
        m = TABLE_RE.match(l)
        if m:
            cur = m.group(1).lower()
            cleaned.append(l)
            continue
        if DOTTED_RE.match(l):
            continue
        if BARE_RE.match(l) and cur in ("transport", "common", "proxies"):
            # transport 表 / INI common 段 / 误落到 proxy 块里的无效键，都要清掉
            continue
        cleaned.append(l)
    lines = cleaned

    if style == "ini":
        new_lines = ["transport.tcp_mux = %s" % mux,
                     "transport.heartbeat_interval = 30",
                     "transport.heartbeat_timeout = 240"]
        idx = None
        for i, l in enumerate(lines):
            if TABLE_RE.match(l) and TABLE_RE.match(l).group(1).lower() == "common":
                idx = i + 1
                break
        if idx is None:
            lines += ["", "[common]"] + new_lines
        else:
            lines[idx:idx] = new_lines
    elif style == "toml-table":
        new_lines = ["tcpMux = %s" % mux, "heartbeatInterval = 30", "heartbeatTimeout = 240"]
        idx = None
        for i, l in enumerate(lines):
            m = TABLE_RE.match(l)
            if m and m.group(1).lower() == "transport":
                idx = i + 1
                break
        lines[idx:idx] = new_lines
    elif style == "toml-dotted":
        new_lines = ["transport.tcpMux = %s" % mux,
                     "transport.heartbeatInterval = 30",
                     "transport.heartbeatTimeout = 240"]
        # 第一张表（含 [[proxies]] 数组表）的位置：根级键必须写在它之前
        first_tbl = len(lines)
        for i, l in enumerate(lines):
            if TABLE_RE.match(l):
                first_tbl = i
                break
        # 在第一张表之前，找最后一行根级 transport.*，插在它后面；找不到就插在表前面
        anchor = first_tbl
        for i in range(first_tbl - 1, -1, -1):
            if re.match(r"^\s*transport\.", lines[i]):
                anchor = i + 1
                break
        lines[anchor:anchor] = new_lines
        # 自检：新增的键必须位于所有表头之前（即属于根表），不能落进任何表内部
        for nl in new_lines:
            idx = lines.index(nl)
            for j in range(idx - 1, -1, -1):
                if TABLE_RE.match(lines[j]):
                    raise ValueError("插入位置错误：%s 落在了表 %s 内部"
                                     % (nl, lines[j].strip()))
    else:  # toml-new
        new_lines = ["", "[transport]", "tcpMux = %s" % mux,
                     "heartbeatInterval = 30", "heartbeatTimeout = 240"]
        lines += new_lines

    return "\n".join(lines), style


# ───────────────────────── 4. 重启 ─────────────────────────

def plist_for(binary, config):
    for path, label, args in launchd_plists():
        blob = " ".join(args)
        if (binary and binary in blob) or (config and config in blob):
            return path, label
    return None, None


def start_frpc(binary, config, old_pids):
    """返回 (方式, 新pid)"""
    plist, label = plist_for(binary, config)
    if plist:
        domain = "gui/%s" % os.getuid()
        if os.path.dirname(os.path.dirname(plist)) != os.path.join(HOME, "Library"):
            domain = "system"       # /Library/LaunchDaemons 属于 system 域
        cmd = "launchctl kickstart -k %s/%s" % (domain, label)
        if domain == "system":
            run("sudo -n %s" % cmd)   # 无密码时静默失败，回落到手工启动
        else:
            run(cmd)
        time.sleep(4)
        procs = frpc_processes()
        if procs:
            return ("launchd:" + label, procs[0][0])

    brew = sh("command -v brew && brew services list 2>/dev/null | grep -i frpc", timeout=8)
    if "frpc" in brew.lower():
        sh("brew services restart frpc")
        time.sleep(4)
        procs = frpc_processes()
        if procs:
            return ("brew", procs[0][0])

    # 手工启动：先结束旧进程，再用同一套参数拉起
    for p_pid, p_cmd in old_pids:
        try:
            os.kill(int(p_pid), 15)
        except Exception:
            pass
    time.sleep(2)
    if binary and config and os.path.isfile(config):
        try:
            with open("/tmp/frpc-manual.log", "wb") as logf:
                subprocess.Popen([binary, "-c", config],
                                 stdout=logf, stderr=logf, stdin=subprocess.DEVNULL,
                                 start_new_session=True)
        except Exception as e:
            say("!! 启动失败: %s" % e)
        for _ in range(10):
            time.sleep(1)
            procs = frpc_processes()
            if procs:
                return ("manual", procs[0][0])
    return (None, None)


# ───────────────────────── 5. 清理垃圾文件 ─────────────────────────

def cleanup_junk():
    removed = []
    for p in ("/data/Application", os.path.join(HOME, "Library", "Application")):
        try:
            if os.path.isfile(p) and os.path.getsize(p) == 0:
                os.remove(p)
                removed.append(p)
        except Exception:
            pass
    return removed


# ───────────────────────── main ─────────────────────────

def main():
    mux = "false"
    explicit_cfg = None
    argv = sys.argv[1:]
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("--mux", "-m") and i + 1 < len(argv):
            mux = argv[i + 1].lower()
            i += 2
            continue
        if a.startswith("--mux="):
            mux = a.split("=", 1)[1].lower()
            i += 1
            continue
        if not a.startswith("-"):
            explicit_cfg = os.path.abspath(os.path.expanduser(a))
        i += 1
    if mux not in ("true", "false"):
        mux = "false"

    say("=== Motely frpc 修复 (%s) ===" % SELF)
    say("HOME=%s" % HOME)
    say("目标: transport.tcpMux = %s" % mux)

    procs = frpc_processes()
    say("\n[1] frpc 进程: %s" % (", ".join("pid=%s" % p for p, _ in procs) if procs else "未运行"))

    if explicit_cfg:
        if not os.path.isfile(explicit_cfg):
            say("!! 指定配置文件不存在: %s" % explicit_cfg)
            sys.exit(2)
        cfg, src = explicit_cfg, "命令行指定"
    else:
        best, cands = discover_config(procs)
        if not best:
            say("\n!! 没找到 frpc 配置文件。候选扫描结果：")
            for src2, p in cands[:20]:
                say("   - [%s] %s" % (src2, p))
            say("\n请把上面输出发给我，或手动确认配置文件路径后重跑本脚本（可加参数：python3 motely_frpc_fix.py '<配置路径>'）")
            sys.exit(2)
        _, cfg, src = best
    say("[2] 配置文件: %s  (来源: %s)" % (cfg, src))

    binary = find_binary(cfg)
    say("[3] frpc 可执行: %s" % (binary or "未找到"))

    backup = cfg + ".bak-" + time.strftime("%Y%m%d-%H%M%S")
    try:
        shutil.copy2(cfg, backup)
        say("[4] 已备份: %s" % backup)
    except Exception as e:
        say("!! 备份失败: %s" % e)
        sys.exit(3)

    try:
        new_text, style = patch_config(cfg, mux)
    except Exception as e:
        say("!! 解析配置失败: %s" % e)
        sys.exit(3)
    say("[5] 配置格式: %s" % style)

    open(cfg, "w", encoding="utf-8").write(new_text)
    say("[6] 已写入 tcpMux=%s / heartbeatInterval=30 / heartbeatTimeout=240" % mux)
    say("    配置关键行:")
    try:
        for l in open(cfg, encoding="utf-8", errors="replace").read().splitlines():
            ls = l.strip().lower()
            if ls.startswith(("serveraddr", "server_addr", "serverport", "server_port",
                              "auth.token", "auth_token", "transport.", "tls.", "tcpmux",
                              "tcp_mux", "heartbeat", "log.level", "log.to")):
                if "token" in ls:
                    l = l.split("=")[0] + "= <已隐藏>"
                say("      %s" % l)
    except Exception as e:
        say("      (读取失败: %s)" % e)

    if binary:
        rc, data = run("'%s' verify -c '%s'" % (binary, cfg))
        if rc > 0:
            say("!! frpc verify 失败(rc=%s)，自动回滚：\n%s" % (rc, data))
            shutil.copy2(backup, cfg)
            sys.exit(4)
        if rc == 0:
            say("[7] frpc verify 通过")
        else:
            say("[7] frpc verify 未返回明确结果(rc=%s)，继续执行：%s" % (rc, data[:200]))

    way, newpid = start_frpc(binary, cfg, procs)
    say("[8] 重启方式: %s  新 pid: %s" % (way or "失败", newpid or "-"))

    # frpc 自己的日志（连接失败原因都在这里）
    logp = "/tmp/frpc-manual.log"
    plist, label = plist_for(binary, cfg)
    if plist:
        try:
            import plistlib as _pl
            with open(plist, "rb") as f:
                d = _pl.load(f)
            for key in ("StandardOutPath", "StandardErrorPath"):
                if d.get(key) and os.path.isfile(d[key]):
                    logp = d[key]
                    break
        except Exception:
            pass
    if os.path.isfile(logp):
        tail = sh("tail -n 12 '%s'" % logp)
        if tail:
            say("    frpc 日志(%s):\n%s" % (logp, "\n".join("      " + x for x in tail.splitlines())))

    rm = cleanup_junk()
    say("[9] 清理垃圾文件: %s" % (", ".join(rm) if rm else "无"))

    say("\n[10] 端到端自检（公网域名，需隧道已恢复）：")
    code = sh("curl -s -o /dev/null -m 10 -w '%{http_code}' https://motely.aiepoch.space/", timeout=15)
    say("     GET /            -> %s" % (code or "000"))
    code2 = sh("curl -s -o /dev/null -m 12 -w '%{http_code}' -X POST https://motely.aiepoch.space/api/attachments", timeout=16)
    say("     POST /api/attachments (无 token，期望 401 而非 000/502) -> %s" % (code2 or "000"))

    if code and code != "000":
        say("\n✅ 隧道已恢复。若 GET 返回 200/401/302 说明链路通了。")
    else:
        say("\n⚠️ 隧道仍未通。若两端 tcpMux 不兼容，请回滚后重跑：")
        say("     python3 - <<'EOF'  （把下面这段原样再跑一次，把 --mux true 传进去）")
    say("\n回滚方式一（还原配置）：cp '%s' '%s'" % (backup, cfg))
    say("回滚方式二（切回 mux）：重跑本脚本并加参数 --mux true")


if __name__ == "__main__":
    main()

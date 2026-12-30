#!/usr/bin/env python3
"""直接向 AgentScope Platform 验证账号密码，不经过本项目，也不打印任何令牌。

用法：
    python3 scripts/check-target-login.py
    python3 scripts/check-target-login.py --account StoneJ20@uww.edu

脚本会分别用「浏览器样式请求头」和「Worker 当前请求头」各请求一次，
用于判断 401 是账号密码问题、请求头问题，还是部署环境（Cloudflare 出口）问题。
密码通过 getpass 隐藏输入，不会被回显或保存。
"""
import argparse
import getpass
import json
import os
import sys
import urllib.error
import urllib.request

BASE = "https://platform.agentscope.io"
CHROME_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
)
PROFILES = [
    (
        "浏览器样式",
        {
            "User-Agent": CHROME_UA,
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "Referer": f"{BASE}/login",
        },
    ),
    (
        "Worker 旧样式",
        {
            "User-Agent": "AgentScopeAutoLogin/1.0 (Cloudflare Workers)",
            "Accept": "application/json",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "Referer": f"{BASE}/",
        },
    ),
]


def post_json(url, payload, headers, timeout=20):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json", "Origin": BASE, **headers},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode("utf-8", "replace")


def get_json(url, headers, timeout=15):
    request = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode("utf-8", "replace")


def parse_json(text):
    try:
        return json.loads(text)
    except Exception:
        return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--account", default="StoneJ20@uww.edu", help="登录邮箱")
    args = parser.parse_args()

    account = args.account.strip()
    password = os.environ.get("TARGET_LOGIN_PASSWORD")
    if password is None:
        password = getpass.getpass("目标站点密码（输入不回显）: ")
    if not password:
        print("未输入密码")
        return 2

    print(f"账号: {account}")
    print(f"登录接口: {BASE}/api/v1/auth/login\n")

    for name, headers in PROFILES:
        status, text = post_json(f"{BASE}/api/v1/auth/login", {"account": account, "password": password}, headers)
        body = parse_json(text)
        error = (body or {}).get("error") or {}
        request_id = (body or {}).get("request_id") or "-"
        data = (body or {}).get("data") or {}
        token = data.get("accessToken") if isinstance(data, dict) else None

        print(f"[{name}] HTTP {status}  request_id={request_id}")
        if token:
            print("  结果: 登录成功，已获取令牌（不显示令牌内容）")
            info_status, info_text = get_json(
                f"{BASE}/api/v1/auth/userinfo",
                {**headers, "Authorization": f"Bearer {token}"},
            )
            info_body = parse_json(info_text) or {}
            info_data = info_body.get("data") if isinstance(info_body.get("data"), dict) else info_body
            if info_status == 200 and isinstance(info_data, dict):
                nickname = info_data.get("nickname") or info_data.get("username") or info_data.get("email") or "-"
                print(f"  userinfo: HTTP {info_status}，目标用户={nickname}")
            else:
                print(f"  userinfo: HTTP {info_status}")
            credits_status, credits_text = get_json(
                f"{BASE}/api/v1/users/me/credits",
                {**headers, "Authorization": f"Bearer {token}"},
            )
            credits_body = parse_json(credits_text) or {}
            credits = credits_body.get("data") if isinstance(credits_body.get("data"), dict) else {}
            if credits_status == 200 and isinstance(credits, dict):
                print(
                    f"  credits: HTTP {credits_status}，可兑换贡献值={credits.get('redeemable_score', '-')}，"
                    f"可用 Credits={credits.get('balance_credits', '-')}"
                )
            else:
                print(f"  credits: HTTP {credits_status}")
        else:
            print(f"  结果: 被拒绝  code={error.get('code') or '-'}  message={error.get('message') or text[:160]}")
        print()

    print("判断方式：")
    print("- 两种请求头都 401：优先检查账号/密码本身（是否 GitHub 注册、是否改过密码、是否复制了空格）。")
    print("- 浏览器样式成功、Worker 旧样式 401：请求头/User-Agent 风控，需要调整 Worker 请求头。")
    print("- 本地直接请求成功、部署的 Worker 仍 401：Cloudflare 出口 IP 被风控，需要改用中转出口。")
    return 0


if __name__ == "__main__":
    sys.exit(main())

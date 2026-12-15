#!/usr/bin/env python3
"""Prepare a TCK update on the App Store and (optionally) send it to App Review.

- makes the App Store version (e.g. 1.5) if it does not exist yet
- removes the "Design & Development ..." credit line from the store description
- writes "What's New" from appstore/whats_new.txt (Kurdish first, then English)
- attaches the uploaded TestFlight build
- with SUBMIT=true: sends the version to App Review

Needs: ASC_KEY_ID, ASC_ISSUER_ID, AUTH_KEY_PATH (.p8), VERSION, BUILD, SUBMIT.
Design & Development Hemn A.Muhammad
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import jwt

API = "https://api.appstoreconnect.apple.com/v1"
BUNDLE_ID = "com.chra4.camera"
CREDIT = re.compile(r"design\s*(&|and|\+)\s*develop", re.I)
EDITABLE = {"PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"}


def token():
    with open(os.environ["AUTH_KEY_PATH"]) as f:
        key = f.read()
    now = int(time.time())
    return jwt.encode({"iss": os.environ["ASC_ISSUER_ID"], "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"},
                      key, algorithm="ES256", headers={"kid": os.environ["ASC_KEY_ID"], "typ": "JWT"})


TOKEN = token()


def call(method, path, body=None, query=None):
    url = API + path + ("?" + urllib.parse.urlencode(query) if query else "")
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        print(f"::error::{method} {path} -> {e.code}\n{e.read().decode(errors='replace')}")
        sys.exit(1)


def clean(desc):
    lines = desc.splitlines()
    kept = [l for l in lines if not CREDIT.search(l)]
    while kept and (not kept[-1].strip() or set(kept[-1].strip()) <= set("-—_•·*=")):
        kept.pop()
    return "\n".join(kept), len(lines) - len(kept)


def main():
    version, build, submit = os.environ["VERSION"], os.environ["BUILD"], os.environ.get("SUBMIT") == "true"
    notes = open(os.path.join(os.path.dirname(__file__), "whats_new.txt"), encoding="utf-8").read().strip()

    app = call("GET", "/apps", query={"filter[bundleId]": BUNDLE_ID})["data"][0]
    app_id = app["id"]
    print(f"App: {app['attributes']['name']} ({app_id})")

    vs = call("GET", f"/apps/{app_id}/appStoreVersions",
              query={"filter[versionString]": version, "filter[platform]": "IOS"})["data"]
    if vs:
        ver = vs[0]
    else:
        ver = call("POST", "/appStoreVersions", {"data": {
            "type": "appStoreVersions", "attributes": {"platform": "IOS", "versionString": version},
            "relationships": {"app": {"data": {"type": "apps", "id": app_id}}}}})["data"]
        print(f"Made App Store version {version}")
    state = ver["attributes"].get("appStoreState")
    print(f"Version {version}: {state}")
    if state not in EDITABLE:
        print(f"::error::Version {version} is '{state}' and can no longer be changed.")
        sys.exit(1)
    vid = ver["id"]

    for loc in call("GET", f"/appStoreVersions/{vid}/appStoreVersionLocalizations")["data"]:
        a = loc["attributes"]
        desc, removed = clean(a.get("description") or "")
        print(f"\n=== {a['locale']}: removed {removed} credit line(s). End of the description now:")
        print("\n".join(desc.splitlines()[-6:]))
        if a.get("promotionalText") and CREDIT.search(a["promotionalText"]):
            print("::warning::the promotional text also has the credit line")
        call("PATCH", f"/appStoreVersionLocalizations/{loc['id']}", {"data": {
            "type": "appStoreVersionLocalizations", "id": loc["id"],
            "attributes": {"description": desc, "whatsNew": notes}}})
        print(f"What's New written for {a['locale']}")

    # the uploaded build (it can take a few minutes until Apple has processed it)
    for _ in range(30):
        bs = call("GET", "/builds", query={"filter[app]": app_id, "filter[version]": build,
                                            "filter[preReleaseVersion.version]": version})["data"]
        if bs and bs[0]["attributes"]["processingState"] == "VALID":
            break
        print("waiting for the build to finish processing ...")
        time.sleep(60)
    else:
        print(f"::error::Build {version} ({build}) is not ready.")
        sys.exit(1)
    b = bs[0]
    if b["attributes"].get("usesNonExemptEncryption") is None:
        call("PATCH", f"/builds/{b['id']}", {"data": {"type": "builds", "id": b["id"],
                                                      "attributes": {"usesNonExemptEncryption": False}}})
    call("PATCH", f"/appStoreVersions/{vid}/relationships/build", {"data": {"type": "builds", "id": b["id"]}})
    print(f"\nBuild {version} ({build}) attached.")

    if not submit:
        print("Not sent to review (SUBMIT is off).")
        return
    open_subs = call("GET", "/reviewSubmissions", query={"filter[app]": app_id, "filter[platform]": "IOS",
                                                         "filter[state]": "READY_FOR_REVIEW"})["data"]
    sub = open_subs[0] if open_subs else call("POST", "/reviewSubmissions", {"data": {
        "type": "reviewSubmissions", "attributes": {"platform": "IOS"},
        "relationships": {"app": {"data": {"type": "apps", "id": app_id}}}}})["data"]
    call("POST", "/reviewSubmissionItems", {"data": {"type": "reviewSubmissionItems", "relationships": {
        "reviewSubmission": {"data": {"type": "reviewSubmissions", "id": sub["id"]}},
        "appStoreVersion": {"data": {"type": "appStoreVersions", "id": vid}}}}})
    call("PATCH", f"/reviewSubmissions/{sub['id']}", {"data": {"type": "reviewSubmissions", "id": sub["id"],
                                                               "attributes": {"submitted": True}}})
    print(f"Version {version} ({build}) sent to App Review.")


if __name__ == "__main__":
    main()

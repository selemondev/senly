#!/usr/bin/env python3
import json
import shutil
import subprocess
import sys

WT = "/Users/brahanus/Desktop/senly-wt/integration/"


def load(path):
	data = json.load(open(path))
	failed, passed = set(), set()
	for file in data["testResults"]:
		name = file["name"].replace(WT, "")
		if file["status"] == "failed" and not file["assertionResults"]:
			failed.add((name, "<FILE>"))
		for assertion in file["assertionResults"]:
			key = (name, assertion["fullName"])
			if assertion["status"] == "failed":
				failed.add(key)
			elif assertion["status"] == "passed":
				passed.add(key)
	return data, failed, passed


def main():
	if sys.argv[1] == "--promote":
		shutil.copyfile(sys.argv[2], sys.argv[3])
		return 0
	current_path, base_path, sha = sys.argv[1], sys.argv[2], sys.argv[3]
	data, failed, passed = load(current_path)
	_, base_failed, _ = load(base_path)
	touched = subprocess.run(
		["git", "-C", WT, "show", "--name-only", "--format=", sha],
		capture_output=True,
		text=True,
	).stdout.split()
	own_tests = {path for path in touched if "/tests/" in path and ".test." in path}
	new_failures = sorted(failed - base_failed)
	own_failures = sorted(key for key in failed if key[0] in own_tests)
	fixed = base_failed - failed
	print(
		f"tests={data['numTotalTests']} passed={len(passed)} failed={len(failed)} "
		f"newly_failing={len(new_failures)} no_longer_failing={len(fixed)}"
	)
	own_ran = {key[0] for key in passed | failed} & own_tests
	print(f"own_test_files={len(own_tests)} ran={len(own_ran)} own_failures={len(own_failures)}")
	missing = sorted(path for path in own_tests - own_ran if not path.endswith(".test-d.ts"))
	print(f"own_missing={missing}")
	for name, title in own_failures:
		print(f"OWN FAIL {name} :: {title[:140]}")
	for name, title in new_failures:
		print(f"NEW FAIL {name} :: {title[:140]}")
	if own_failures or missing:
		return 1
	if new_failures:
		for name in sorted({name for name, _ in new_failures}):
			print(f"RERUN {name}")
		return 10
	return 0


sys.exit(main())

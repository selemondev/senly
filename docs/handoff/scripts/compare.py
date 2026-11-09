#!/usr/bin/env python3
import json
import sys

ROOTS = ["/Users/brahanus/Desktop/senly-wt/integration/", "/Users/brahanus/Desktop/senly/", "/private/tmp/senly-repaired/"]


def load(path):
	data = json.load(open(path))
	failed, passed, skipped = set(), set(), set()
	for file in data["testResults"]:
		name = file["name"]
		for root in ROOTS:
			name = name.replace(root, "")
		if file["status"] == "failed" and not file["assertionResults"]:
			failed.add((name, "<FILE>"))
		for assertion in file["assertionResults"]:
			key = (name, assertion["fullName"])
			if assertion["status"] == "failed":
				failed.add(key)
			elif assertion["status"] == "passed":
				passed.add(key)
			else:
				skipped.add(key)
	return data, failed, passed, skipped


def main():
	current_path = sys.argv[1]
	previous_path = sys.argv[2] if len(sys.argv) > 2 else None
	data, failed, passed, skipped = load(current_path)
	print(f"tests={data['numTotalTests']} passed={len(passed)} failed={len(failed)} skipped={len(skipped)}")
	if previous_path:
		_, prev_failed, prev_passed, _ = load(previous_path)
		new_failures = sorted(failed - prev_failed)
		fixed = sorted(prev_failed - failed)
		print(f"newly_failing={len(new_failures)} no_longer_failing={len(fixed)}")
		for name, title in new_failures[:25]:
			print(f"  NEW FAIL {name} :: {title[:110]}")
		by_file = {}
		for name, _ in fixed:
			by_file[name] = by_file.get(name, 0) + 1
		for name, count in sorted(by_file.items())[:25]:
			print(f"  fixed {count:>2} {name}")
	else:
		by_file = {}
		for name, _ in failed:
			by_file[name] = by_file.get(name, 0) + 1
		for name, count in sorted(by_file.items()):
			print(f"  failing {count:>2} {name}")


main()

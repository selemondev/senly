import sys
import xml.etree.ElementTree as ET


path, *expected = sys.argv[1:]
report = ET.parse(path).getroot()
files = {case.attrib["file"] for case in report.iter("testcase")}
missing = set(expected) - files
if missing:
    raise SystemExit(f"Missing tests for {sorted(missing)}")
if report.get("skipped") != "0" or report.find(".//skipped") is not None:
    raise SystemExit(f"Skipped tests in {path}")

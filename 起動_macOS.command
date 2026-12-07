#!/bin/sh
quiz_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
open "$quiz_dir/dist/index.html"

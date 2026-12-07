#!/bin/sh
quiz_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
xdg-open "$quiz_dir/dist/index.html"

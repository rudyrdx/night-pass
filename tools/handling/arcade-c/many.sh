#!/bin/sh
# Several bends at once: many.sh <jobs> <bends separated by spaces> -- <arguments for bends.ts>
jobs=$1; shift
list=""
while [ "$1" != "--" ]; do list="$list $1"; shift; done
shift
echo $list | tr ' ' '\n' | xargs -P "$jobs" -I{} node --import tsx tools/handling/arcade-c/bends.ts bends={} "$@"

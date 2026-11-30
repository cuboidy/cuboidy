"""Cycle-safe hierarchy resolution, the LENIENT parent policy. Port of
`resolveHierarchy` in ts/packages/core/src/forest.ts.

A parent that is absent, names the item itself, names no item, or would close
a cycle makes the item a root, so malformed input cannot hang the rig or make
both members of a cycle vanish. The strict counterpart is the manifest
reader's §11.5 refusal.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Dict, Iterable, List, Optional, TypeVar

T = TypeVar("T")

# Why an item's declared parent was not used.
DROPPED_SELF = "self"
DROPPED_UNKNOWN = "unknown"
DROPPED_CYCLE = "cycle"


@dataclass(frozen=True)
class Hierarchy:
    # Effective parent per id; None for a root.
    parent_of: Dict[str, Optional[str]]
    # Ids whose declared parent was dropped, and why.
    dropped: Dict[str, str]
    # Every id after its effective parent, stable with respect to input order.
    order: List[str]


def resolve_hierarchy(
    items: Iterable[T], id_of: Callable[[T], str], parent_of: Callable[[T], Optional[str]]
) -> Hierarchy:
    declared: Dict[str, Optional[str]] = {}
    ids: List[str] = []
    for item in items:
        i = id_of(item)
        if i in declared:
            continue  # first id wins
        declared[i] = parent_of(item)
        ids.append(i)

    effective: Dict[str, Optional[str]] = {}
    dropped: Dict[str, str] = {}
    for i in ids:
        parent = declared[i]
        if parent is None:
            effective[i] = None
            continue
        if parent == i:
            effective[i] = None
            dropped[i] = DROPPED_SELF
            continue
        if parent not in declared:
            effective[i] = None
            dropped[i] = DROPPED_UNKNOWN
            continue
        # Walk DECLARED parents, so the verdict does not depend on input order;
        # a chain leading into a cycle is dropped too.
        seen = {i}
        cur: Optional[str] = parent
        closes = False
        while cur is not None:
            if cur in seen:
                closes = True
                break
            seen.add(cur)
            cur = declared.get(cur)
        if closes:
            effective[i] = None
            dropped[i] = DROPPED_CYCLE
        else:
            effective[i] = parent

    order: List[str] = []
    placed = set()

    def place(i: str) -> None:
        # Iterative rather than recursive: a chain is as deep as a model's
        # part list, and Python's recursion limit is a fact about the host.
        chain = []
        cur: Optional[str] = i
        while cur is not None and cur not in placed:
            chain.append(cur)
            cur = effective[cur]
        for c in reversed(chain):
            placed.add(c)
            order.append(c)

    for i in ids:
        place(i)
    return Hierarchy(effective, dropped, order)

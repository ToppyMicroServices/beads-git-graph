import { expect, it } from "vitest";

import { graphRouteNeighbors } from "../src/beadsGraphModel";

it("traverses one edge at a time across branches, joins, cycles and isolated tasks", () => {
  const edges = [
    ["a", "b"],
    ["a", "c"],
    ["b", "d"],
    ["c", "d"],
    ["d", "a"]
  ].map(([fromId, toId]) => ({ fromId, toId }));
  expect(graphRouteNeighbors("a", edges)).toEqual({ Prerequisites: ["d"], Dependents: ["b", "c"] });
  expect(graphRouteNeighbors("d", edges)).toEqual({ Prerequisites: ["b", "c"], Dependents: ["a"] });
  expect(graphRouteNeighbors("z", edges)).toEqual({ Prerequisites: [], Dependents: [] });
});

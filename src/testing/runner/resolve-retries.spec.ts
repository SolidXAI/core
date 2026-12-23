import { resolveRunRetries } from "./resolve-retries";

describe("resolveRunRetries", () => {
  it.each([
    [undefined, 1],
    [null, 1],
    ["abc", 1],
    [NaN, 1],
    [0, 0],
    [2, 2],
    ["2", 2],
    [3, 3],
    [10, 3],
    [-4, 0],
    [1.6, 2],
  ])("%p -> %p", (input, expected) => {
    expect(resolveRunRetries(input)).toBe(expected);
  });
});

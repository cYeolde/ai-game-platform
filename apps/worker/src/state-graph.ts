export type Node<State, Id extends string> = {
  run(state: State): Promise<Id | null>;
  edges: readonly Id[];
};

export async function runGraph<State, Id extends string>(
  graph: Readonly<Record<Id, Node<State, Id>>>, state: State, start: Id, signal: AbortSignal,
) {
  let current: Id | null = start;
  while (current !== null) {
    signal.throwIfAborted();
    const node: Node<State, Id> = graph[current];
    const next = await node.run(state);
    if (next !== null && !node.edges.includes(next)) throw new Error('Invalid generation graph transition');
    current = next;
  }
}

export function buildAgentBeadUpdateArgs(values: {
  issueId: string;
  assignee: string;
  expectedOwner?: string;
  notes: readonly string[];
  metadata: readonly string[];
}) {
  return [
    "update",
    values.issueId,
    ...(values.expectedOwner === undefined
      ? []
      : ["--if-assignee", values.expectedOwner, "--if-status", "in_progress"]),
    "--assignee",
    values.assignee,
    "--status",
    "in_progress",
    "--append-notes",
    values.notes.join("\n"),
    ...values.metadata.flatMap((entry) => ["--set-metadata", entry])
  ];
}

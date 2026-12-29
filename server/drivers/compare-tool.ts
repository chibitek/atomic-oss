/** Compare uses the normal coordinator; no separate execution engine. */
export const compareBotsTool = {
  name: "compare_bots",
  description: "Compare 2-4 reachable bots via coordinate_bots rules. Saves outputs, actual models and HTML locally; retries task logging. End your turn; results resume you.",
  inputSchema: { type: "object", additionalProperties: false, properties: {
    bot_ids: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 4, uniqueItems: true },
    message: { type: "string", minLength: 1, maxLength: 4000 },
    request_key: { type: "string", pattern: "^[A-Za-z0-9_-]{1,100}$" },
  }, required: ["bot_ids", "message", "request_key"] },
};

export const listRoomTargetsTool = {
    name: "list_room_targets",
    description: "Discover actual Atomic teammates and rooms in your allowed teams. Works in a normal bot conversation too; no room is required. Returns bot and room IDs, roles and working folders, never other conversations' history. Use these bots, not native coding helpers with similar names, when the user asks their team to work together.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  };

import { createContext } from "react";
import * as v from "valibot";
import { CREATE_CANVAS_ID } from "./createModel";
import { readCreateLocalState, writeCreateLocalState } from "./createLocalState";

export const DEFAULT_CREATE_CONVERSATION_ID = "default";
export const CreateConversationCanvas = createContext(CREATE_CANVAS_ID);
const fileName = "create-conversations.json";
const schema = v.object({
  active: v.string(),
  items: v.array(v.object({ id: v.string(), title: v.nullable(v.string()), pinned: v.boolean(),
    deletedAt: v.optional(v.nullable(v.number()), null),
  })),
});

export type CreateConversations = v.InferOutput<typeof schema>;
export type CreateConversation = CreateConversations["items"][number];
export const emptyCreateConversations: CreateConversations = { active: DEFAULT_CREATE_CONVERSATION_ID, items: [] };

export function createConversationCanvasId(id: string): string {
  return id === DEFAULT_CREATE_CONVERSATION_ID ? CREATE_CANVAS_ID : `${CREATE_CANVAS_ID}:${id}`;
}

export function conversationLabel(item: CreateConversation): string {
  return item.title ?? "未命名对话";
}

export async function readCreateConversations(): Promise<CreateConversations> {
  const content = await readCreateLocalState(fileName);
  if (content === null) return emptyCreateConversations;
  const saved = v.parse(schema, content);
  if (saved.items.some(item => item.id === saved.active && item.deletedAt === null)) return saved;
  return { ...saved, active: DEFAULT_CREATE_CONVERSATION_ID };
}

export function saveCreateConversations(state: CreateConversations): Promise<void> {
  return writeCreateLocalState(fileName, state);
}

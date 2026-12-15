import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { agent } from "@/src/services/agent/AgentOrchestrator";
import type { AgentExecutionOptions } from "@/src/services/agent/AgentOrchestrator.interface";
import { conversationRepository as repo } from "@/src/services/storage/SQLiteService";
import { speechSynthesis } from "@/src/services/voice";
import { useSettings } from "@/src/store/settings";
import type { AssistantState, Message, ToolCall } from "@/src/types";
import { newId } from "@/src/utils/format";

export function useConversation(initialId: string | null) {
  const { settings } = useSettings();
  const [convId, setConvId] = useState<string | null>(initialId);
  const [title, setTitle] = useState("New conversation");
  const [messages, setMessages] = useState<Message[]>([]);
  const [state, setState] = useState<AssistantState>("idle");
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(initialId));

  const busy = useRef(false);
  const msgsRef = useRef<Message[]>([]);
  const convIdRef = useRef<string | null>(initialId);
  const activeSwitchRef = useRef(0);

  useEffect(() => {
    msgsRef.current = messages;
  }, [messages]);

  useEffect(() => {
    convIdRef.current = convId;
  }, [convId]);

  // Always stop speech synthesis when unmounting, including for new conversations
  useEffect(() => {
    const switchRef = activeSwitchRef;
    return () => {
      switchRef.current++;
      speechSynthesis.stop();
    };
  }, []);

  useEffect(() => {
    const switchToken = ++activeSwitchRef.current;
    speechSynthesis.stop();
    busy.current = false;
    convIdRef.current = initialId;
    let cancelled = false;

    (async () => {
      await Promise.resolve();
      if (cancelled || switchToken !== activeSwitchRef.current) return;

      setConvId(initialId);
      setTitle("New conversation");
      setMessages([]);
      msgsRef.current = [];
      setState("idle");
      setSpeakingId(null);

      if (!initialId) {
        setLoading(false);
        return;
      }

      setLoading(true);
      try {
        const [c, m] = await Promise.all([repo.getConversation(initialId), repo.getMessages(initialId)]);
        if (cancelled || switchToken !== activeSwitchRef.current) return;
        if (c) setTitle(c.title);
        setMessages(m);
        msgsRef.current = m;
      } catch (e) {
        if (!cancelled && switchToken === activeSwitchRef.current) {
          console.warn("[useConversation] loadMessages failed:", e);
        }
      } finally {
        if (!cancelled && switchToken === activeSwitchRef.current) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initialId]);

  const push = useCallback(async (m: Message, switchToken: number) => {
    if (switchToken === activeSwitchRef.current) {
      setMessages((cur) => {
        const next = [...cur, m];
        msgsRef.current = next;
        return next;
      });
    }
    await repo.addMessage(m);
  }, []);

  const speak = useCallback(
    async (m: Message) => {
      setSpeakingId(m.id);
      setState("speaking");
      try {
        await speechSynthesis.speak(m.content, { rate: settings.speechRate, voice: settings.voice });
      } finally {
        setSpeakingId((cur) => (cur === m.id ? null : cur));
        setState((s) => (s === "speaking" ? "idle" : s));
      }
    },
    [settings.speechRate, settings.voice]
  );

  const stopSpeaking = useCallback(() => {
    speechSynthesis.stop();
    setSpeakingId(null);
    setState((s) => (s === "speaking" ? "idle" : s));
  }, []);

  const reply = useCallback(
    async (cid: string, text: string, tool: ToolCall | null, switchToken: number) => {
      const m: Message = { id: newId(), conversationId: cid, role: "assistant", content: text, createdAt: Date.now(), tool };
      await push(m, switchToken);
      if (switchToken !== activeSwitchRef.current) return;
      if (settings.autoPlayback && tool?.status !== "pending_confirmation") {
        void speak(m);
      } else {
        setState("idle");
      }
    },
    [push, settings.autoPlayback, speak]
  );

  const send = useCallback(
    async (raw: string, options?: AgentExecutionOptions) => {
      const text = raw.trim();
      if (!text || busy.current) return;
      const switchToken = activeSwitchRef.current;
      busy.current = true;
      speechSynthesis.stop();

      try {
        let cid = convIdRef.current;
        if (!cid) {
          const c = await repo.createConversation(text.length > 42 ? `${text.slice(0, 40)}…` : text);
          if (switchToken !== activeSwitchRef.current) return;
          cid = c.id;
          convIdRef.current = c.id;
          setConvId(c.id);
          setTitle(c.title);
        }
        const history = msgsRef.current;
        await push({ id: newId(), conversationId: cid, role: "user", content: text, createdAt: Date.now(), tool: null }, switchToken);
        if (switchToken !== activeSwitchRef.current) return;

        setState("processing");
        const guardedSetState = (s: AssistantState) => {
          if (switchToken === activeSwitchRef.current) {
            setState(s);
          }
        };
        const res = await agent.handle(text, history, guardedSetState, options);
        await reply(cid, res.text, res.tool, switchToken);
      } catch (e) {
        console.warn("[useConversation] send failed:", e);
        if (switchToken === activeSwitchRef.current) {
          setState("error");
        }
      } finally {
        if (switchToken === activeSwitchRef.current) {
          busy.current = false;
        }
      }
    },
    [push, reply]
  );

  const resolveTool = useCallback(
    async (messageId: string, approved: boolean, options?: AgentExecutionOptions) => {
      const cid = convIdRef.current;
      const msg = msgsRef.current.find((m) => m.id === messageId);
      if (!msg?.tool || !cid || busy.current) return;
      const switchToken = activeSwitchRef.current;
      busy.current = true;

      try {
        const guardedSetState = (s: AssistantState) => {
          if (switchToken === activeSwitchRef.current) {
            setState(s);
          }
        };
        const res = await agent.resolveConfirmation(msg.tool, approved, guardedSetState, options);
        const updated = res.tool!;
        if (switchToken === activeSwitchRef.current) {
          setMessages((cur) => cur.map((m) => (m.id === messageId ? { ...m, tool: updated } : m)));
        }
        await repo.updateMessageTool(messageId, updated);
        await reply(cid, res.text, null, switchToken);
      } catch (e) {
        console.warn("[useConversation] resolveTool failed:", e);
        if (switchToken === activeSwitchRef.current) {
          setState("error");
        }
      } finally {
        if (switchToken === activeSwitchRef.current) {
          busy.current = false;
        }
      }
    },
    [reply]
  );

  const retry = useCallback(
    async (messageId: string) => {
      const msg = msgsRef.current.find((m) => m.id === messageId);
      if (msg && msg.role === "user") {
        await send(msg.content);
      }
    },
    [send]
  );

  return useMemo(
    () => ({
      convId,
      title,
      messages,
      state,
      setState,
      speakingId,
      loading,
      send,
      retry,
      resolveTool,
      speak,
      stopSpeaking,
    }),
    [convId, title, messages, state, speakingId, loading, send, retry, resolveTool, speak, stopSpeaking]
  );
}

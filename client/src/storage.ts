export function getOrCreateClientId(): string {
  const key = "flowchat_client_id";
  const existing = localStorage.getItem(key);
  if (existing) return existing;
  const id = "c_" + Math.random().toString(36).slice(2, 10) + "_" + Date.now();
  localStorage.setItem(key, id);
  return id;
}
export function getUsername(): string | null { return localStorage.getItem("flowchat_username"); }
export function setUsername(u: string) { localStorage.setItem("flowchat_username", u); }

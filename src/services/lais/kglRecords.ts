import { apiFetch } from "../api/apiClient";

export interface KglRecordCreation {
  success: boolean;
  created: boolean;
  data: {
    Transaction_ID: string;
    version_name: string;
    object_id?: number;
    global_id?: string;
    name?: string;
  };
}

export function ensureKglRecordOnStartEditing(versionName: string, sessionId: string): Promise<KglRecordCreation> {
  return apiFetch("/lais-records/start-editing", {
    method: "POST",
    json: { version_name: versionName, session_id: sessionId },
  });
}

export interface RegistrationEntry {
  raw: string;
  value: unknown;
  path: string | null;
}
export interface EditResult {
  text: string;
  changed: boolean;
}
export interface ArrayRange {
  open: number;
  close: number;
  bodyStart: number;
  bodyEnd: number;
}
export function stripJsonc(text: string): string;
export function parseConfig(text: string): Record<string, unknown>;
export function pluginsArrayRange(text: string): ArrayRange | null;
export function splitArrayItems(body: string): string[];
export function registrationValue(entry: unknown): string | null;
export function registrationEntries(text: string): RegistrationEntry[];
export function addRegistration(text: string, absolutePath: string): EditResult;
export function removeRegistration(text: string, absolutePath: string): EditResult;

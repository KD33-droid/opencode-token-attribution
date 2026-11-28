export type CheckStatus = "PASS" | "WARN" | "FAIL";
export interface DoctorCheck {
  name: string;
  status: CheckStatus;
  detail: string;
}
export interface DoctorOptions {
  config?: string | null;
  installDir?: string | null;
  json?: boolean;
  help?: boolean;
}
export function runDoctor(opts: DoctorOptions): DoctorCheck[];

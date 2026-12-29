import type { PermissionKey } from '../../shared/permissions.js';
import type { RoleDTO, TeamMemberDTO } from '../../shared/types.js';
import type { Database } from '../db/client.js';

export interface AuthContext {
  member: TeamMemberDTO;
  roles: RoleDTO[];
  permissions: PermissionKey[];
  highestRolePosition: number;
  assignedProjectIds: string[];
  devBypass: boolean;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    auth: AuthContext;
    db: Database;
    requestId: string;
  };
};

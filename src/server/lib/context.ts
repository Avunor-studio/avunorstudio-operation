import type { PermissionKey } from '../../shared/permissions';
import type { RoleDTO, TeamMemberDTO } from '../../shared/types';
import type { Database } from '../db/client';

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

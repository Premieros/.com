import { rpc } from '../rpc';

export const branchWebsiteApi = {
  editorOrigin(p: { p_branch: string }) {
    return rpc<string | null>('branch_website_editor_origin', p);
  },
};

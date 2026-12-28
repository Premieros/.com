import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PartyRegisterTools } from '@/features/parties/components/PartyRegisterTools';
import { EmbeddedCenterPage } from '@/components/design/EmbeddedCenterPage';
import { WorkspaceToolbarTarget } from '@/components/WorkspaceToolbar';

describe('party register tools placement',()=>{
  it('uses the shared toolbar for a direct register, with controls mounted once',()=>{
    const target=document.createElement('div');document.body.appendChild(target);
    try {
      const result=render(<WorkspaceToolbarTarget.Provider value={target}><PartyRegisterTools testId="party-tools"><button>Filter parties</button></PartyRegisterTools></WorkspaceToolbarTarget.Provider>);
      expect(within(target).getByTestId('party-tools')).toHaveClass('flex-nowrap');
      expect(screen.getAllByRole('button',{name:'Filter parties'})).toHaveLength(1);
      expect(result.container).not.toContainElement(screen.getByTestId('party-tools'));
      result.unmount();expect(target).toBeEmptyDOMElement();
    } finally { target.remove(); }
  });
  it('preserves the inline group for embedded centers and standalone renders',()=>{
    const target=document.createElement('div');document.body.appendChild(target);
    try {
      const result=render(<WorkspaceToolbarTarget.Provider value={target}><EmbeddedCenterPage><PartyRegisterTools testId="party-tools"><button>Filter parties</button></PartyRegisterTools></EmbeddedCenterPage></WorkspaceToolbarTarget.Provider>);
      expect(target).toBeEmptyDOMElement();expect(within(result.container).getByTestId('party-tools')).toHaveClass('flex-wrap');
      result.unmount();const standalone=render(<PartyRegisterTools testId="party-tools"><button>Filter parties</button></PartyRegisterTools>);
      expect(within(standalone.container).getByTestId('party-tools')).toHaveClass('flex-wrap');
    } finally {target.remove();}
  });
});

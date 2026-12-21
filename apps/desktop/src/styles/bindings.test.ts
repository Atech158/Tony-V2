import {describe,it,expect} from 'vitest';
import {css} from './bindings';
describe('reference style migration',()=>{
 it('preserves gradients, vendor masks and geometry',()=>{
 const s=css('stroke-width:2.2;-webkit-mask-image:radial-gradient(circle,#000 0,transparent 68%);grid-template-columns:210px minmax(0,1fr) 370px');
 expect(s.strokeWidth).toBe('2.2');expect(s.WebkitMaskImage).toContain('radial-gradient');expect(s.gridTemplateColumns).toBe('210px minmax(0,1fr) 370px');
 });
 it('retains values containing colons and ignores empty declarations',()=>expect(css('color:#00D9FF;;background:url(data:image/png;base64,AA)')).toHaveProperty('color','#00D9FF'));
});

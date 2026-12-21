import { Background } from './screens/Background';
import { Core } from './screens/Core';
import { StandbyText } from './screens/StandbyText';
import { TopBar } from './screens/TopBar';
import { Rail } from './screens/Rail';
import { CoreViewOverlays } from './screens/CoreViewOverlays';
import { TextScreen } from './screens/TextScreen';
import { MemoryScreen } from './screens/MemoryScreen';
import { ContextScreen } from './screens/ContextScreen';
import { ProjectsScreen } from './screens/ProjectsScreen';
import { DevicesScreen } from './screens/DevicesScreen';
import { HistoryScreen } from './screens/HistoryScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { DiagScreen } from './screens/DiagScreen';
import { SpecScreen } from './screens/SpecScreen';
import { Confirm } from './screens/Confirm';
import { Onboarding } from './screens/Onboarding';
import { css, type Bindings } from './styles/bindings';
export function ApprovedView({v}:{v:Bindings}){return <div id="tony-root" style={css("position:relative;width:100vw;height:100vh;overflow:hidden;background:#05080D;color:#E1F2FF;font:400 14px/1.5 Inter,sans-serif;min-width:1100px;min-height:640px")}><Background v={v}/><Core v={v}/><StandbyText v={v}/><TopBar v={v}/><Rail v={v}/><CoreViewOverlays v={v}/><TextScreen v={v}/><MemoryScreen v={v}/><ContextScreen v={v}/><ProjectsScreen v={v}/><DevicesScreen v={v}/><HistoryScreen v={v}/><SettingsScreen v={v}/><DiagScreen v={v}/><SpecScreen v={v}/><Confirm v={v}/><Onboarding v={v}/></div>;}

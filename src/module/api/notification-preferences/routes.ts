import {Router, type IRouter} from 'express';
import gaurd from '../../../middleware/gaurd';
import * as ctrl from './controller';
import * as valid from './validator';

const router: IRouter = Router();
router.use(gaurd);
router.get('/', ctrl.getPreferences);
router.put('/', valid.updatePreferences, ctrl.updatePreferences);

export const name = 'notification-preferences';
export default router;

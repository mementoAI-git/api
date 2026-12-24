import type {NextFunction, Response} from 'express';
import {StatusCodes} from 'http-status-codes';
import {responsHandler, validateRequest} from '../../../utils/helpers';
import type {IRequest} from '../../../utils/interface';
import * as service from './service';

export async function getPreferences(
  req: IRequest,
  res: Response,
  next: NextFunction,
) {
  try {
    const {message, data} = await service.getPreferences(req.auth.id);
    return responsHandler(res, StatusCodes.OK, message, data);
  } catch (error) {
    next(error);
  }
}

export async function updatePreferences(
  req: IRequest,
  res: Response,
  next: NextFunction,
) {
  try {
    validateRequest(req);
    const {message, data} = await service.updatePreferences(
      req.auth.id,
      req.body,
    );
    return responsHandler(res, StatusCodes.OK, message, data);
  } catch (error) {
    next(error);
  }
}

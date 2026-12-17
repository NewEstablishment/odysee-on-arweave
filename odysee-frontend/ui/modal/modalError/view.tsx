import React from 'react';
import { Modal } from 'modal/modal';
import { useAppDispatch } from 'redux/hooks';
import { doDismissError } from 'redux/actions/notifications';
import { doHideModal } from 'redux/actions/app';

// Note: It accepts an object for 'error', but never pass Error itself as Error
// cannot be stringified (unless the code below is updated to handle that).
type Props = {
  error:
    | string
    | {
        message: string;
        cause?: any;
      };
};

function ModalError(props: Props) {
  const { error } = props;
  const dispatch = useAppDispatch();

  const closeModal = () => {
    dispatch(doDismissError());
    dispatch(doHideModal());
  };

  const errorObj =
    typeof error === 'string'
      ? {
          message: error,
          cause: undefined,
        }
      : error;
  const errorKeyLabels: Record<string, string> = {
    connectionString: __('API connection string'),
    method: __('Method'),
    params: __('Parameters'),
    code: __('Error code'),
    message: __('Error message'),
    data: __('Error data'),
    cause: __('Error data'),
  };
  const errorInfoList: React.ReactNode[] = [];

  for (const key of Object.keys(errorObj)) {
    const label = errorKeyLabels[key];

    if (label !== 'skip') {
      const rawVal = typeof errorObj[key] === 'string' ? errorObj[key] : JSON.stringify(errorObj[key]);
      const val = cleanErrorText(rawVal);
      errorInfoList.push(
        <li key={key}>
          <strong>{label}</strong>: {val}
        </li>
      );
    }
  }

  return (
    <Modal isOpen contentLabel={__('Error')} title={__('Error')} className="error-modal" onConfirmed={closeModal}>
      <p>
        {__(
          "We're sorry that Odysee has encountered an error. Please try again or reach out to hello@odysee.com with detailed information."
        )}
      </p>
      <ul className="error-modal__error-list ul--no-style">{errorInfoList}</ul>
    </Modal>
  );
}

function cleanErrorText(value) {
  if (typeof value !== 'string') return value;
  if (/<!doctype html|<html[\s>]/i.test(value)) return 'Received an HTML response instead of JSON';
  return value;
}

export default ModalError;

import { WEB_PUBLISH_SIZE_LIMIT_GB } from 'config';
import * as ICONS from 'constants/icons';
import React from 'react';
import Button from 'component/button';
import Icon from 'component/common/icon';
import classnames from 'classnames';
import PublishStatusCard from 'component/publish/shared/publishStatusCard';
import { useAppSelector, useAppDispatch } from 'redux/hooks';
import { selectPublishFormValue } from 'redux/selectors/publish';
import { doUpdateFile } from 'redux/actions/publish';
import './style.scss';
import '../publishFile/style.scss';

type Props = {
  disabled?: boolean;
};

export default function PublishFilePicker(props: Props) {
  const { disabled } = props;
  const dispatch = useAppDispatch();
  const filePath = useAppSelector((state) => selectPublishFormValue(state, 'filePath'));
  const fileVideoCodec = useAppSelector((state) => state.publish.fileVideoCodec);
  const duration = useAppSelector((state) => selectPublishFormValue(state, 'fileDur'));
  const isVid = useAppSelector((state) => selectPublishFormValue(state, 'fileVid'));

  const TV_PUBLISH_SIZE_LIMIT_GB_STR = String(WEB_PUBLISH_SIZE_LIMIT_GB);
  const currentPath = typeof filePath === 'string' ? filePath : filePath?.name;
  const hasFile = !!filePath;
  const [isDragging, setIsDragging] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const isBadCodec = isVid && !duration && fileVideoCodec !== '';

  function handleFileChange(file: File) {
    dispatch(doUpdateFile(file as WebFile, true));
  }

  function handleInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) handleFileChange(file);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFileChange(file);
  }

  function handleDragOver(e: React.DragEvent) {
    e.preventDefault();
    setIsDragging(true);
  }

  function handleDragLeave(e: React.DragEvent) {
    e.preventDefault();
    setIsDragging(false);
  }

  return (
    <div className="publish-file-picker">
      <input
        ref={fileInputRef}
        type="file"
        style={{ display: 'none' }}
        onChange={handleInputChange}
        accept="video/*,audio/*,image/*,application/*,text/*,.zip,.md,.pdf,.html,.epub,.docx,.odt,.txt,.csv,.json,.xml,.lbry,.stl,.obj,.fbx,.gcode,.cbr,.cbz,.cbt"
      />

      {!hasFile ? (
        <div
          className={classnames('publish-file-picker__dropzone', {
            'publish-file-picker__dropzone--dragging': isDragging,
            'publish-file-picker__dropzone--disabled': disabled,
          })}
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onClick={() => !disabled && fileInputRef.current?.click()}
        >
          <Icon icon={ICONS.PUBLISH} size={48} />
          <p className="publish-file-picker__dropzone-title">{__('Drag and drop a file to upload')}</p>
          <p className="publish-file-picker__dropzone-subtitle">
            {__('Or click to browse. Videos, audio, and images accepted.')}
          </p>
          <Button
            button="primary"
            label={__('Select File')}
            onClick={(e) => {
              e.stopPropagation();
              fileInputRef.current?.click();
            }}
          />
          <p className="publish-file-picker__dropzone-limit">
            {__('Max file size: %limit% GB', { limit: TV_PUBLISH_SIZE_LIMIT_GB_STR })}
          </p>
        </div>
      ) : (
        <div className="publish-file-picker__selected">
          <h3 className="publish-file-picker__title">{__('Selected File')}</h3>
          <div className="publish-file-picker__selected-info">
            <div className="publish-file-picker__selected-details">
              <span className="publish-file-picker__selected-name">{currentPath}</span>
            </div>
            <Button
              button="primary"
              icon={ICONS.REFRESH}
              label={__('Change')}
              onClick={() => fileInputRef.current?.click()}
            />
          </div>

          {isBadCodec && (
            <PublishStatusCard
              variant="error"
              icon={<Icon icon={ICONS.ALERT} size={20} />}
              title={__('Incompatible Encoding')}
              description={
                <>
                  {__("Couldn't detect the video encoding. This video will not be playable in most browsers.")}{' '}
                  <Button button="link" label={__('Upload Guide')} href="https://help.odysee.tv/category-uploading/" />
                </>
              }
            />
          )}

          {isVid && filePath && !isBadCodec && (
            <PublishStatusCard
              variant="recommended"
              icon={<Icon icon={ICONS.COMPLETE} size={20} />}
              title={__('Ready to Upload')}
              description={__('Your file is compatible and ready to be published.')}
            />
          )}
        </div>
      )}
    </div>
  );
}

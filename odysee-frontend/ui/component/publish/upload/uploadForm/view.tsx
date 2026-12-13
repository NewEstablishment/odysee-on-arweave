import type { DoPublishDesktop } from 'redux/actions/publish';

import { SITE_NAME } from 'config';
import React, { useEffect, useState } from 'react';
import { buildURI, isURIValid, isNameValid } from 'util/lbryURI';
import { lazyImport } from 'util/lazyImport';
import { hyperbeamUploadEnabled } from 'util/hyperbeamDevices';
import * as THUMBNAIL_STATUSES from 'constants/thumbnail_upload_statuses';
import Button from 'component/button';
import ChannelSelector from 'component/channelSelector';
import classnames from 'classnames';
import TagsSelect from 'component/tagsSelect';
import PublishDescription from 'component/publish/shared/publishDescription';
import PublishAdditionalOptions from 'component/publish/shared/publishAdditionalOptions';
import PublishFormErrors from 'component/publish/shared/publishFormErrors';
import PublishStreamReleaseDate from 'component/publish/shared/publishStreamReleaseDate';
import PublishVisibility from 'component/publish/shared/publishVisibility';
import PublishFile from 'component/publish/upload/publishFile';
import PublishFilePicker from 'component/publish/upload/publishFilePicker';
import PublishTitleUrl from 'component/publish/shared/publishTitleUrl';
import PublishProtectedContent from 'component/publishProtectedContent';
import Card from 'component/common/card';
import I18nMessage from 'component/i18nMessage';
import * as PUBLISH_MODES from 'constants/publish_types';
import Spinner from 'component/spinner';
import { BITRATE } from 'constants/publish';
import { SOURCE_NONE } from 'constants/publish_sources';
import * as ICONS from 'constants/icons';
import Icon from 'component/common/icon';
import PublishTemplateButton from 'component/publish/shared/publishTemplateButton';
import PublishWizard from 'component/publish/shared/publishWizard';
import PublishControlTags from 'component/publish/shared/publishControlTags/view';
import PublishSummary from 'component/publish/shared/publishSummary/view';
import PublishTagsPicker from 'component/publish/shared/publishTagsPicker/view';
import { v4 as uuid } from 'uuid';
import { useAppSelector, useAppDispatch } from 'redux/hooks';
import { doResetThumbnailStatus, doClearPublish, doUpdatePublishForm, doPublishDesktop } from 'redux/actions/publish';
import { doResolveUri, doCheckPublishNameAvailability } from 'redux/actions/claims';
import { selectIsStreamPlaceholderForUri } from 'redux/selectors/claims';
import {
  selectPublishFormValues,
  selectIsStillEditing,
  selectMemberRestrictionStatus,
  selectPublishFormValue,
  selectMyClaimForUri,
  selectPrevFileSizeTooBig,
} from 'redux/selectors/publish';
import * as RENDER_MODES from 'constants/file_render_modes';
import * as SETTINGS from 'constants/settings';
import { doClaimInitialRewards } from 'redux/actions/rewards';
import {
  selectUnclaimedRewardValue,
  selectIsClaimingInitialRewards,
  selectHasClaimedInitialRewards,
} from 'redux/selectors/rewards';
import { selectModal, selectActiveChannelClaim, selectIncognito } from 'redux/selectors/app';
import { selectClientSetting } from 'redux/selectors/settings';
import { makeSelectFileRenderModeForUri } from 'redux/selectors/content';
import { doFetchCreatorSettings } from 'redux/actions/comments';
import { doClearPlayingUri } from 'redux/actions/content';
import { selectUploadTemplatesForChannelId } from 'redux/selectors/comments';

const loadSelectThumbnail = () => import('component/selectThumbnail' /* webpackChunkName: "selectThumbnail" */);
const SelectThumbnail: React.LazyExoticComponent<React.ComponentType<any>> = lazyImport(loadSelectThumbnail);
const loadPublishPrice = () => import('component/publish/shared/publishPrice' /* webpackChunkName: "publish" */);
const PublishPrice: React.LazyExoticComponent<React.ComponentType<any>> = lazyImport(loadPublishPrice);

let previewOrderCounter = 0;

type Props = {
  disabled: boolean;
};

function UploadForm(props: Props) {
  const { disabled = false } = props;
  const dispatch = useAppDispatch();

  // Entering create/edit is an explicit task switch. Stop the previous viewer
  // instead of leaving its draggable overlay above the wizard's navigation.
  useEffect(() => {
    dispatch(doClearPlayingUri());
  }, [dispatch]);

  const publishFormValues = useAppSelector(selectPublishFormValues);
  const myClaimForUri = useAppSelector((state) => selectMyClaimForUri(state, true));
  const permanentUrl = (myClaimForUri && myClaimForUri.permanent_url) || '';
  const isPostClaim = useAppSelector(
    (state) => makeSelectFileRenderModeForUri(permanentUrl)(state) === RENDER_MODES.MARKDOWN
  );
  const isLivestreamClaim = useAppSelector((state) => selectIsStreamPlaceholderForUri(state, permanentUrl));
  const isStillEditing = useAppSelector(selectIsStillEditing);
  const filePath = useAppSelector((state) => selectPublishFormValue(state, 'filePath'));
  const fileSizeTooBig = useAppSelector((state) => selectPublishFormValue(state, 'fileSizeTooBig'));
  const prevFileSizeTooBig = useAppSelector(selectPrevFileSizeTooBig);
  const remoteUrl = useAppSelector((state) => selectPublishFormValue(state, 'remoteFileUrl'));
  const publishSuccess = useAppSelector((state) => selectPublishFormValue(state, 'publishSuccess'));
  const memberRestrictionStatus = useAppSelector(selectMemberRestrictionStatus);
  const totalRewardValue = useAppSelector(selectUnclaimedRewardValue);
  const modal = useAppSelector(selectModal);
  const enablePublishPreview = useAppSelector((state) => selectClientSetting(state, SETTINGS.ENABLE_PUBLISH_PREVIEW));
  const activeChannelClaim = useAppSelector(selectActiveChannelClaim);
  const incognito = useAppSelector(selectIncognito);
  const isClaimingInitialRewards = useAppSelector(selectIsClaimingInitialRewards);
  const hasClaimedInitialRewards = useAppSelector(selectHasClaimedInitialRewards);

  const {
    tags,
    bid,
    bidError,
    editingURI,
    title,
    thumbnail,
    thumbnailError,
    uploadThumbnailStatus,
    description,
    fileText,
    fileBitrate,
    name,
    channelId,
    publishing,
    publishError,
    releaseTimeError,
  } = publishFormValues;

  const updatePublishForm = React.useCallback((v: UpdatePublishState) => dispatch(doUpdatePublishForm(v)), [dispatch]);
  const clearPublish = React.useCallback(() => dispatch(doClearPublish()), [dispatch]);
  const resolveUri = React.useCallback((uri: string) => dispatch(doResolveUri(uri)), [dispatch]);
  const publish: DoPublishDesktop = React.useCallback(
    (fp, preview) => dispatch(doPublishDesktop(fp, preview)),
    [dispatch]
  );
  const resetThumbnailStatus = React.useCallback(() => dispatch(doResetThumbnailStatus()), [dispatch]);
  const checkAvailability = React.useCallback((n: string) => dispatch(doCheckPublishNameAvailability(n)), [dispatch]);
  const claimInitialRewards = React.useCallback(() => dispatch(doClaimInitialRewards()), [dispatch]);
  const fetchCreatorSettings = React.useCallback((cid: string) => dispatch(doFetchCreatorSettings(cid)), [dispatch]);

  const inEditMode = Boolean(editingURI);
  const mode: string = PUBLISH_MODES.FILE;
  const [waitForFile, setWaitForFile] = useState(false);
  const activeStep = useAppSelector((state) => state.publish.activeStep ?? 0);
  const setActiveStep = (step: number) => updatePublishForm({ activeStep: step } as any);
  const [detailsNextAttempted, setDetailsNextAttempted] = React.useState(false);
  const thumbnailSectionRef = React.useRef<HTMLDivElement | null>(null);
  const TAGS_LIMIT = 5;
  const missingRequiredFile = mode === PUBLISH_MODES.FILE && !editingURI && !filePath && !remoteUrl;
  const emptyPostError = mode === PUBLISH_MODES.POST && (!fileText || fileText.trim() === '');
  const formDisabled = emptyPostError || publishing;
  const isInProgress = filePath || editingURI || name || title;

  React.useEffect(() => {
    if (!isInProgress) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [!!isInProgress]);
  const activeChannelName = activeChannelClaim && activeChannelClaim.name;
  const activeChannelId = activeChannelClaim && activeChannelClaim.claim_id;
  const templateChannelId = channelId || activeChannelId;
  const uploadTemplates = useAppSelector((state) =>
    templateChannelId ? selectUploadTemplatesForChannelId(state, templateChannelId) : []
  );
  const defaultUploadTemplate = React.useMemo(() => {
    return uploadTemplates
      .filter((template) => template.isPinned && template.data && Object.keys(template.data).length > 0)
      .sort((a, b) => Number(b.lastUsedAt || b.createdAt || 0) - Number(a.lastUsedAt || a.createdAt || 0))[0];
  }, [uploadTemplates]);
  const publishDetailsAreClear =
    !title && !name && !description && !thumbnail && (!Array.isArray(tags) || tags.length === 0);
  const fileMimeType =
    myClaimForUri && myClaimForUri.value && myClaimForUri.value.source
      ? myClaimForUri.value.source.media_type
      : undefined;
  const thumbnailUploaded = uploadThumbnailStatus === THUMBNAIL_STATUSES.COMPLETE && thumbnail;
  const waitingForFile = waitForFile && !remoteUrl && !filePath;
  const formValidLessFile =
    name &&
    isNameValid(name) &&
    title &&
    // No transcoder in HyperBEAM mode, so the bitrate ceiling does not gate publish.
    (hyperbeamUploadEnabled() || fileBitrate < BITRATE.MAX) &&
    bid &&
    // A HyperBEAM upload derives no display metadata from a thumbnail, so it is
    // not required there; the legacy publish path still requires one.
    (thumbnail || hyperbeamUploadEnabled()) &&
    !bidError &&
    !emptyPostError &&
    !releaseTimeError &&
    !(thumbnailError && !thumbnailUploaded) &&
    !(uploadThumbnailStatus === THUMBNAIL_STATUSES.IN_PROGRESS);
  const isOverwritingExistingClaim = !editingURI && myClaimForUri;
  const formValid =
    (hyperbeamUploadEnabled() || !(fileSizeTooBig && !(isStillEditing && prevFileSizeTooBig))) &&
    (!memberRestrictionStatus.isApplicable || memberRestrictionStatus.isSelectionValid) &&
    (isOverwritingExistingClaim
      ? false
      : editingURI && !filePath
        ? isStillEditing && formValidLessFile && !waitingForFile
        : formValidLessFile);
  const [previewing, setPreviewing] = React.useState(false);
  const isClear = !filePath && !title && !name && !description && !thumbnail;

  const [fileSource, setFileSource] = useState();
  const changeFileSource = (state) => setFileSource(state);
  const [showSchedulingOptions, setShowSchedulingOptions] = useState(false);

  // -- Effects (unchanged) --
  useEffect(() => {
    if (!hyperbeamUploadEnabled() && !hasClaimedInitialRewards) {
      claimInitialRewards();
    }
  }, [hasClaimedInitialRewards, claimInitialRewards]);

  useEffect(() => {
    if (templateChannelId && !inEditMode) {
      fetchCreatorSettings(templateChannelId);
    }
  }, [templateChannelId, inEditMode, fetchCreatorSettings]);

  useEffect(() => {
    if (!modal) {
      const timer = setTimeout(() => setPreviewing(false), 250);
      return () => clearTimeout(timer);
    }
  }, [modal]);

  useEffect(() => {
    if (publishError) {
      setPreviewing(false);
      updatePublishForm({ publishError: undefined });
    }
  }, [publishError]);

  useEffect(() => {
    if (publishing || publishSuccess) {
      clearPublish();
    }
  }, [clearPublish]);

  useEffect(() => {
    if (!thumbnail) {
      resetThumbnailStatus();
    }
  }, [thumbnail, resetThumbnailStatus]);

  useEffect(() => {
    let uri;
    try {
      uri = name && buildURI({ streamName: name, activeChannelName } as LbryUrlObj, true);
    } catch (e) {}

    if (activeChannelName && name) {
      try {
        const uriLessChannel = buildURI({ streamName: name }, true);
        resolveUri(uriLessChannel);
      } catch (e) {}
    }

    const isValid = uri && isURIValid(uri);
    if (uri && isValid && checkAvailability && name) {
      resolveUri(uri);
      checkAvailability(name);
      updatePublishForm({ uri });
    }
  }, [name, activeChannelName, resolveUri, updatePublishForm, checkAvailability]);

  useEffect(() => {
    if (editingURI) {
      resolveUri(editingURI);
    }
  }, [editingURI, resolveUri]);

  useEffect(() => {
    if (incognito) {
      updatePublishForm({ channel: undefined, channelId: undefined });
    } else if (activeChannelName) {
      updatePublishForm({ channel: activeChannelName, channelId: activeChannelId });
    }
  }, [activeChannelName, activeChannelId, incognito, updatePublishForm]);

  useEffect(() => {
    setShowSchedulingOptions(fileSource === SOURCE_NONE);
  }, [fileSource]);

  useEffect(() => {
    void loadSelectThumbnail();
    void loadPublishPrice();
  }, []);

  // -- Handlers --
  function handlePublish() {
    publish(filePath, false);
  }

  // -- Submit label --
  let submitLabel;
  if (isClaimingInitialRewards) {
    submitLabel = __('Claiming credits...');
  } else if (publishing) {
    submitLabel = inEditMode ? __('Updating...') : __('Publishing...');
  } else if (previewing) {
    submitLabel = <Spinner type="small" />;
  } else {
    submitLabel = inEditMode ? __('Update') : __('Publish');
  }

  const isFormIncomplete =
    isClaimingInitialRewards ||
    missingRequiredFile ||
    formDisabled ||
    !formValid ||
    uploadThumbnailStatus === THUMBNAIL_STATUSES.IN_PROGRESS ||
    previewing;

  // -- Form persistence --
  const activeFormId = useAppSelector((state) => selectPublishFormValue(state, 'activeFormId'));
  const formId = React.useRef(activeFormId && !activeFormId.startsWith('__new_') ? activeFormId : uuid());
  const defaultTemplateAppliedRef = React.useRef<string | null>(null);
  const previewOrderRef = React.useRef(++previewOrderCounter);

  const savedStep = useAppSelector((state) => state.publish.activeStep);

  const applyActiveChannel = React.useCallback(() => {
    if (incognito) {
      updatePublishForm({ channel: undefined, channelId: undefined });
    } else if (activeChannelName) {
      updatePublishForm({ channel: activeChannelName, channelId: activeChannelId });
    }
  }, [activeChannelName, activeChannelId, incognito, updatePublishForm]);

  React.useLayoutEffect(() => {
    const currentPublish = window.store?.getState?.()?.publish;
    if (!currentPublish?.editingURI) {
      dispatch({ type: 'PUBLISH_RESTORE_FORM', data: { id: formId.current } });
    }
    dispatch({ type: 'PUBLISH_SET_ACTIVE_FORM', data: { id: formId.current } });
    const s = window.store?.getState?.()?.publish;
    setActiveStep(s?.activeStep ?? 0);
    if (!s?.bid) updatePublishForm({ bid: 0.001 });
    if (!s?.channel || s.channel === 'anonymous') applyActiveChannel();
    return () => {
      const currentState = window.store?.getState?.()?.publish;
      if (currentState?.activeFormId === formId.current) {
        dispatch({ type: 'PUBLISH_SAVE_FORM', data: { id: formId.current } });
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    if (editingURI && title && name && activeStep === 0) {
      setActiveStep(1);
    }
  }, [editingURI, title, name]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useLayoutEffect(() => {
    if (activeFormId && activeFormId !== formId.current) {
      dispatch({ type: 'PUBLISH_SAVE_FORM', data: { id: formId.current } });
      const isNew = activeFormId.startsWith('__new_');
      const newId = isNew ? uuid() : activeFormId;
      formId.current = newId;
      defaultTemplateAppliedRef.current = null;
      dispatch({ type: 'PUBLISH_RESTORE_FORM', data: { id: newId } });
      dispatch({ type: 'PUBLISH_SET_ACTIVE_FORM', data: { id: newId } });
      const s = window.store?.getState?.()?.publish;
      if (s) setActiveStep(s.activeStep ?? 0);
      if (isNew) applyActiveChannel();
    }
  }, [activeFormId]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    if (inEditMode || !templateChannelId || !defaultUploadTemplate?.data || !publishDetailsAreClear) {
      return;
    }

    const defaultTemplateKey = `${formId.current}:${templateChannelId}:${defaultUploadTemplate.id}`;

    if (defaultTemplateAppliedRef.current === defaultTemplateKey) {
      return;
    }

    updatePublishForm({ ...defaultUploadTemplate.data });
    defaultTemplateAppliedRef.current = defaultTemplateKey;
  }, [defaultUploadTemplate, inEditMode, publishDetailsAreClear, templateChannelId, updatePublishForm]);

  // -- Wizard steps --
  const isThumbnailStep = activeStep === 1;
  const isThumbnailUploading = uploadThumbnailStatus === THUMBNAIL_STATUSES.IN_PROGRESS;
  const showThumbnailRequiredError = detailsNextAttempted && isThumbnailStep && !thumbnail;
  const showThumbnailUploadError = detailsNextAttempted && isThumbnailStep && isThumbnailUploading;
  const showThumbnailInvalidError =
    detailsNextAttempted && isThumbnailStep && !!thumbnail && thumbnailError && !thumbnailUploaded;
  const showThumbnailFeedback = showThumbnailRequiredError || showThumbnailUploadError || showThumbnailInvalidError;
  const thumbnailFeedbackMessage = showThumbnailUploadError
    ? __('Your thumbnail is still uploading. Wait for it to finish before continuing.')
    : showThumbnailRequiredError
      ? __('Choose a thumbnail before continuing. Upload an image or paste an image URL.')
      : __('This thumbnail could not be loaded. Choose another image or paste a valid image URL.');

  function handleDetailsInvalid() {
    setDetailsNextAttempted(true);

    if (!thumbnail || isThumbnailUploading || (thumbnailError && !thumbnailUploaded)) {
      window.setTimeout(() => {
        thumbnailSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 0);
    }
  }

  const wizardSteps = [
    {
      label: inEditMode ? 'File (Optional)' : 'File',
      validate: () => inEditMode || !missingRequiredFile,
    },
    {
      label: 'Details',
      onInvalid: handleDetailsInvalid,
      validate: () =>
        !!title &&
        !!name &&
        isNameValid(name) &&
        // HyperBEAM uploads do not require a thumbnail (mirrors formValidLessFile);
        // without this waiver the final submit silently bounces back here.
        (!!thumbnail || hyperbeamUploadEnabled()) &&
        !isOverwritingExistingClaim &&
        !(thumbnailError && !thumbnailUploaded) &&
        uploadThumbnailStatus !== THUMBNAIL_STATUSES.IN_PROGRESS,
    },
    {
      label: 'Visibility',
    },
    {
      label: inEditMode ? 'Update' : 'Publish',
    },
  ];

  if (publishing || publishFormValues.type !== 'file') {
    return (
      <div className="main--empty">
        <Spinner delayed />
      </div>
    );
  }

  return (
    <div className="card-stack">
      <h1 className="page__title page__title--margin">
        <Icon icon={ICONS.PUBLISH} />
        {(() => {
          const currentFilename =
            filePath instanceof File ? filePath.name : typeof filePath === 'string' ? filePath : null;
          if (inEditMode) {
            return <label>{__('Edit Upload')}</label>;
          }
          if (!currentFilename) {
            return <label>{__('Upload a file')}</label>;
          }
          return (
            <label className="publish-wizard__title-label">
              {__('Upload')} <span className="publish-wizard__title-filename">{currentFilename}</span>
            </label>
          );
        })()}
        <span className="publish-wizard__title-actions">
          {!isClear && !inEditMode && (
            <Button onClick={() => clearPublish()} icon={ICONS.REFRESH} button="primary" label={__('Clear')} />
          )}
          {!inEditMode && <PublishTemplateButton />}
        </span>
      </h1>

      <PublishWizard
        steps={wizardSteps}
        activeStep={activeStep}
        onStepChange={setActiveStep}
        onPublish={handlePublish}
        publishLabel={submitLabel}
        publishDisabled={isFormIncomplete}
        publishing={publishing || previewing}
        publishFooterLeft={<ChannelSelector disabled={publishing} isPublishMenu />}
      >
        {/* Step 1: File */}
        <div className="card-stack">
          <Card
            background
            body={
              <div className="publish-row">
                <PublishFilePicker disabled={disabled || publishing} />
              </div>
            }
          />
        </div>

        {/* Step 2: Details */}
        <div className="card-stack">
          <Card
            background
            body={
              <div className="publish-details">
                <PublishTitleUrl disabled={disabled || publishing} />
                <div>
                  <h3 className="publish-details__title">{__('Description')}</h3>
                  <PublishDescription disabled={disabled || publishing} />
                </div>
                <div
                  ref={thumbnailSectionRef}
                  className={classnames({
                    'publish-details__thumbnail': showThumbnailFeedback,
                    'publish-details__thumbnail--needs-attention': showThumbnailFeedback,
                  })}
                >
                  <h3 className="publish-details__title">{__('Thumbnail')}</h3>
                  {showThumbnailFeedback && (
                    <div className="publish-details__thumbnail-feedback" role="alert">
                      <Icon icon={ICONS.ALERT} size={18} />
                      <span>{thumbnailFeedbackMessage}</span>
                    </div>
                  )}
                  <SelectThumbnail />
                </div>
                <div>
                  <h3 className="publish-details__title">{__('Tags')}</h3>
                  <PublishTagsPicker
                    tags={tags}
                    limitSelect={TAGS_LIMIT}
                    onAdd={(newTags) => {
                      const validatedTags = [];
                      newTags.forEach((newTag) => {
                        if (!tags.some((tag) => tag.name === newTag.name)) {
                          validatedTags.push(newTag);
                        }
                      });
                      updatePublishForm({ tags: [...tags, ...validatedTags] });
                    }}
                    onRemove={(clickedTag) => {
                      const newTags = tags.slice().filter((tag) => tag.name !== clickedTag.name);
                      updatePublishForm({ tags: newTags });
                    }}
                  />
                </div>
                <PublishAdditionalOptions
                  disabled={formDisabled}
                  showSchedulingOptions={showSchedulingOptions}
                  defaultExpand={false}
                />
              </div>
            }
          />
        </div>

        {/* Step 3: Visibility */}
        <div className="card-stack">
          <Card
            background
            body={
              <div className="publish-details">
                <PublishVisibility />
                <PublishProtectedContent claim={myClaimForUri} />
                <PublishPrice disabled={formDisabled} />
                <PublishControlTags
                  tags={tags}
                  onSelect={(newTags) => {
                    const validatedTags = [];
                    newTags.forEach((newTag) => {
                      if (!tags.some((tag) => tag.name === newTag.name)) {
                        validatedTags.push(newTag);
                      }
                    });
                    updatePublishForm({ tags: [...tags, ...validatedTags] });
                  }}
                  onRemove={(clickedTag) => {
                    const newTags = tags.slice().filter((tag) => tag.name !== clickedTag.name);
                    updatePublishForm({ tags: newTags });
                  }}
                />
              </div>
            }
          />
        </div>

        {/* Step 4: Publish */}
        <div className="card-stack">
          <Card
            background
            body={
              <div className="publish-details publish-details--publish">
                <PublishSummary />

                {showSchedulingOptions && <PublishStreamReleaseDate />}

                <div>
                  {!formDisabled && (!formValid || missingRequiredFile) && (
                    <PublishFormErrors
                      title={title}
                      mode={mode}
                      waitForFile={waitingForFile}
                      missingRequiredFile={missingRequiredFile}
                    />
                  )}
                  <div className="help">
                    <I18nMessage
                      tokens={{
                        odysee_terms_of_service: (
                          <Button
                            button="link"
                            href="https://odysee.com/$/tos"
                            label={__('%site_name% Terms of Service', { site_name: SITE_NAME })}
                          />
                        ),
                        odysee_community_guidelines: (
                          <Button
                            button="link"
                            href="https://help.odysee.tv/communityguidelines/"
                            target="_blank"
                            label={__('Community Guidelines')}
                          />
                        ),
                      }}
                    >
                      By continuing, you accept the %odysee_terms_of_service% and %odysee_community_guidelines%.
                    </I18nMessage>
                  </div>
                </div>
              </div>
            }
          />
        </div>
      </PublishWizard>
    </div>
  );
}

export default UploadForm;

import React from 'react';
import Button from 'component/button';
import * as FILE_LIST from 'constants/file_list';
import * as ICONS from 'constants/icons';
import { FileListContext } from 'page/fileListPublished/view';
import classnames from 'classnames';
import { FormField } from 'component/common/form';
import { useLocation, useNavigate } from 'react-router-dom';
import RightSideActions from './internal/rightSideActions/view';
import { useAppDispatch } from 'redux/hooks';
import { doClearClaimSearch, doFetchClaimListMine } from 'redux/actions/claims';
import { hyperbeamUploadEnabled } from 'util/hyperbeamDevices';
import { SEARCH_FILTERS } from 'util/hyperbeamSearch';
type Props = {
  filterType: string;
  setFilterType: (type: string) => void;
};
export default function ClaimListHeader(props: Props) {
  const { filterType, setFilterType } = props;
  const dispatch = useAppDispatch();
  const fetchClaimListMine: typeof doFetchClaimListMine = (...args) => dispatch(doFetchClaimListMine(...args));
  const {
    fetching,
    method,
    params,
    channelIdsClaimList,
    sortOption,
    isFilteringEnabled,
    updateFilteringSetting,
    setFilterParamsChanged,
  } = React.useContext(FileListContext);
  const navigate = useNavigate();
  const { search } = useLocation();
  const urlParams = new URLSearchParams(search);

  function handleFilterTypeChange(value) {
    urlParams.set(FILE_LIST.FILTER_TYPE_KEY, value);
    setFilterType(value);
    setFilterParamsChanged(true);
    const url = `?${urlParams.toString()}`;
    navigate(url);
  }

  return (
    <>
      <div className="section__header-action-stack">
        <div className="section__header--actions">
          <div className="claim-search__wrapper--wrap">
            {/* Filter Options */}
            <div className="claim-search__menu-group">
              <div className="claim-search__menu-subgroup">
                {Object.values(FILE_LIST.FILE_TYPE)
                  // Native uploads have no reposts, unlisted/scheduled tags,
                  // or paid tiers yet; those filters can only ever be empty.
                  .filter(
                    (info: FilterInfo) =>
                      !hyperbeamUploadEnabled() ||
                      info.key === FILE_LIST.FILE_TYPE.ALL.key ||
                      info.key === FILE_LIST.FILE_TYPE.UPLOADS.key
                  )
                  // No message key holds an LBC fee.
                  .filter(
                    (info: FilterInfo) => info.key !== FILE_LIST.FILE_TYPE.PAID_LEGACY.key || SEARCH_FILTERS.lbcFee
                  )
                  .map((info: FilterInfo) => (
                    <Button
                      button="alt"
                      key={info.label}
                      label={__(info.label)}
                      aria-label={info.ariaLabel}
                      onClick={() => handleFilterTypeChange(info.key)}
                      className={classnames(`button-toggle`, `button-toggle__upload-type-filter`, {
                        'button-toggle--active': filterType === info.key,
                      })}
                    />
                  ))}
              </div>
            </div>
          </div>

          <RightSideActions />
        </div>
        {/* Second button row */}
        <div className="section__header-action-stack">
          <div className="section__header--actions">
            <div className="claim-search__wrapper--wrap">
              <div className="claim-search__menu-group">
                <div className="claim-search__menu-subgroup">
                  <Button
                    button="alt"
                    label={__('Refresh')}
                    disabled={fetching}
                    icon={ICONS.REFRESH}
                    onClick={() => {
                      if (method === FILE_LIST.METHOD.CLAIM_LIST) {
                        fetchClaimListMine(
                          1,
                          isFilteringEnabled ? FILE_LIST.PAGE_SIZE_ALL_ITEMS : params.page_size,
                          true,
                          [],
                          true,
                          channelIdsClaimList
                        );
                      } else {
                        dispatch(doClearClaimSearch());
                      }
                    }}
                  />{' '}
                  <div className="claim-search__menu-group enable-filters-checkbox">
                    <FormField
                      label={__('Search & Sort')}
                      name="enable_filters"
                      type="checkbox"
                      checked={isFilteringEnabled}
                      onChange={() => {
                        updateFilteringSetting(!isFilteringEnabled, sortOption);
                        setFilterParamsChanged(true);
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

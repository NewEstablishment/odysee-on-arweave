import React from 'react';
import { FormField } from 'component/common/form';
import SUPPORTED_LANGUAGES from 'constants/supported_languages';
import { LANGUAGE } from 'constants/settings';
import { sortLanguageMap } from 'util/default-languages';
import { useAppSelector, useAppDispatch } from 'redux/hooks';
import { doSetClientSetting } from 'redux/actions/settings';
import { selectLanguage } from 'redux/selectors/settings';

export default function SettingLanguage() {
  const dispatch = useAppDispatch();
  const language = useAppSelector(selectLanguage);

  return (
    <FormField
      name="language_select"
      type="select"
      onChange={(e) => dispatch(doSetClientSetting(LANGUAGE, e.target.value))}
      value={language}
    >
      {sortLanguageMap(SUPPORTED_LANGUAGES).map(([langKey, langName]) => (
        <option key={langKey} value={langKey}>
          {langName as string}
        </option>
      ))}
    </FormField>
  );
}

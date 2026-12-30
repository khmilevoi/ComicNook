// Only a deliberately selected local profile can populate these defaults.
export const profile = /* LIBRARY_PROFILE */{};
export const guideConfig = {key:'guide',title:'Порядок чтения',extended:'С дополнениями',tree:[],...profile.guide};
export const volumeGroups = profile.volumeGroups || [];

const STORAGE_KEY = 'wordnest_pronunciation_preferences_v1';

function normalizePreferences(preferences = {}){
  const pitch = Number.isInteger(preferences.pitch)
    ? Math.max(-20, Math.min(20, preferences.pitch))
    : 0;
  return {
    gender: preferences.gender === 'male' ? 'male' : 'female',
    pitch
  };
}

export function readPronunciationPreferences(){
  try{
    return normalizePreferences(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'));
  }catch{
    return normalizePreferences();
  }
}

export function savePronunciationPreferences(gender, pitch){
  const preferences = normalizePreferences({ gender, pitch });
  try{
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  }catch(error){
    console.warn('Could not save pronunciation preferences.', error);
  }
  return preferences;
}
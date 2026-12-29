import globals from 'globals'
export default [{
 files:['src/client/**/*.js'],
 languageOptions:{globals:globals.browser},
 rules:{'no-undef':'error','no-unused-vars':['error',{args:'none'}],'no-unreachable':'error','no-dupe-keys':'error'}
}]